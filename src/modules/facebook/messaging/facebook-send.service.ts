import {
  BadGatewayException,
  ForbiddenException,
  GatewayTimeoutException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FacebookPageCredentialService } from '../pages/facebook-page-credential.service.js';
import { uploadDiagnostic } from '../../messages/upload-diagnostic.js';
import {
  isTrustedMessagingPayload,
  messagingPolicyException,
  type FacebookMessagingPayload,
} from './facebook-messaging.js';

type FacebookApiError = {
  code?: number;
  message?: string;
  error_subcode?: number;
  type?: string;
  fbtrace_id?: string;
  is_transient?: boolean;
};

type FacebookSendResponse = {
  recipient_id?: string;
  message_id?: string;
  error?: FacebookApiError;
};

type FacebookUploadResponse = {
  attachment_id?: string;
  error?: FacebookApiError;
};

type FacebookSendErrorCode =
  | 'FACEBOOK_MESSAGING_WINDOW_EXPIRED'
  | 'FACEBOOK_HUMAN_AGENT_PERMISSION_REQUIRED'
  | 'FACEBOOK_TOKEN_INVALID'
  | 'FACEBOOK_PERMISSION_DENIED'
  | 'FACEBOOK_RECIPIENT_UNAVAILABLE'
  | 'FACEBOOK_RATE_LIMITED'
  | 'FACEBOOK_REQUEST_TIMEOUT'
  | 'FACEBOOK_SEND_FAILED';

/**
 * Messenger reuses Graph code 10. The closed messaging window is code 10
 * together with subcode 2534022, 2018278, or 2018065. Code 551 and subcode
 * 1545041 mean the person is unavailable. A code is never treated as a subcode.
 * Sources: Messenger Platform error codes and Graph API error handling.
 */
const MESSAGING_WINDOW_SUBCODES = new Set([2534022, 2018278, 2018065]);
const HUMAN_AGENT_PERMISSION_SUBCODES = new Map([
  [10, 2534044], // App doesn't have Human Agent Tag Access.
  [100, 2018276], // Cannot tag messages with HUMAN_AGENT without prior approval.
]);
const TOKEN_INVALID_SUBCODES = new Set([458, 459, 460, 463, 464, 467, 492]);
const RATE_LIMIT_CODES = new Set([
  4, 17, 32, 341, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006, 80008,
  80009, 80014,
]);

/** Distinguishes an agent cancellation from provider and timeout failures. */
export class FacebookRequestAbortedError extends Error {
  constructor(operation: string) {
    super(`${operation} was aborted`);
    this.name = 'FacebookRequestAbortedError';
  }
}

@Injectable()
export class FacebookSendService {
  private readonly logger = new Logger(FacebookSendService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly pageCredentials: FacebookPageCredentialService,
  ) {}

  async ownsMessengerThread(pageMetaId: string, customerPsid: string) {
    const appId = this.config.get<string>('META_APP_ID');
    if (!appId) return false;
    const { version, accessToken } = await this.getConfiguration(pageMetaId, 'STANDARD', true);
    const url = new URL(`https://graph.facebook.com/${version}/${encodeURIComponent(pageMetaId)}/thread_owner`);
    url.searchParams.set('recipient', customerPsid);
    const body = await this.facebookRequest<{
      data?: Array<{ thread_owner?: { app_id?: string | number; expiration?: number } }>;
      error?: FacebookApiError;
    }>(url.toString(), { headers: { Authorization: `Bearer ${accessToken}` } }, 'thread owner check');
    const owner = body.data?.[0]?.thread_owner;
    return body.data?.length === 1 && owner?.app_id != null && String(owner.app_id) === appId &&
      (owner.expiration == null || owner.expiration * 1000 > Date.now());
  }

  async sendAutomationMessage(input: {
    pageMetaId: string;
    customerPsid: string;
    message: object;
    dispatch: (start: () => Promise<Response>) => Promise<Response | null>;
  }) {
    const { version, accessToken } = await this.getConfiguration(input.pageMetaId, 'STANDARD', true);
    const response = await input.dispatch(() => fetch(
      `https://graph.facebook.com/${version}/${encodeURIComponent(input.pageMetaId)}/messages`,
      {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipient: { id: input.customerPsid },
          messaging_type: 'RESPONSE',
          message: input.message,
        }),
        signal: AbortSignal.timeout(15_000),
      },
    ));
    if (!response) return { kind: 'blocked' as const };
    const body = (await response.json()) as FacebookSendResponse;
    if (response.ok && typeof body.message_id === 'string' && body.message_id) {
      return { kind: 'sent' as const, messageId: body.message_id };
    }
    this.logFacebookFailure('facebook.automation_send.failed', response.status, body.error, 'STANDARD');
    if (response.status >= 400 && response.status < 500 && body.error?.code) {
      if (response.status === 429 || RATE_LIMIT_CODES.has(body.error.code)) {
        return { kind: 'retryable' as const };
      }
      return { kind: 'rejected' as const };
    }
    return { kind: 'unknown' as const };
  }

  async sendMessage(input: {
    pageMetaId: string;
    customerPsid: string;
    text: string;
    messaging: FacebookMessagingPayload;
    signal?: AbortSignal;
    uploadId?: string;
  }): Promise<{ message_id: string }> {
    const messaging = trustedMessaging(input.messaging);
    const mode = messagingMode(messaging);
    const { version, accessToken } = await this.getConfiguration(input.pageMetaId, mode);
    const url = `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(input.pageMetaId)}/messages`;
    uploadDiagnostic(input.uploadId, 'facebook.text_send.started', { aborted: input.signal?.aborted ?? false });

    let response: Response;
    let body: FacebookSendResponse;

    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: facebookSendBody(input.customerPsid, messaging, { text: input.text }),
        signal: input.signal
          ? AbortSignal.any([input.signal, AbortSignal.timeout(10_000)])
          : AbortSignal.timeout(10_000),
      });
      uploadDiagnostic(input.uploadId, 'facebook.text_send.fetch_completed', { aborted: input.signal?.aborted ?? false });
      body = (await response.json()) as FacebookSendResponse;
    } catch (error) {
      this.handleTransportFailure(error, {
        signal: input.signal,
        operation: 'Facebook text send',
        event: 'facebook.text_send.failed',
        timeoutMessage: 'Facebook send request timed out',
        networkMessage: 'Unable to reach Facebook Messenger',
        uploadId: input.uploadId,
        abortedEvent: 'facebook.text_send.aborted',
      });
    }

    if (!response.ok) {
      this.rejectFacebookResponse(
        response,
        body?.error,
        'facebook.text_send.failed',
        'Facebook rejected the message',
        mode,
      );
    }

    if (typeof body.message_id !== 'string' || !body.message_id) {
      throw new BadGatewayException('Facebook did not return a message ID', {
        errorCode: 'FACEBOOK_SEND_FAILED',
      });
    }

    return { message_id: body.message_id };
  }

  async uploadAttachment(input: {
    pageMetaId: string;
    messaging: FacebookMessagingPayload;
    buffer: Buffer;
    mimeType: string;
    fileName: string;
    type: 'image' | 'file' | 'video' | 'audio';
    signal?: AbortSignal;
    uploadId?: string;
  }): Promise<{ attachment_id: string }> {
    uploadDiagnostic(input.uploadId, 'facebook.attachment_upload.enter', {
      type: input.type,
      mimeType: input.mimeType,
      fileName: input.fileName,
      byteLength: input.buffer.length,
      aborted: input.signal?.aborted ?? false,
    });
    const mode = messagingMode(trustedMessaging(input.messaging));
    const { version, accessToken } = await this.getConfiguration(input.pageMetaId, mode);
    const form = new FormData();
    form.append(
      'message',
      JSON.stringify({
        attachment: { type: input.type, payload: { is_reusable: true } },
      }),
    );
    form.append(
      'filedata',
      new Blob([new Uint8Array(input.buffer)], { type: input.mimeType }),
      input.fileName,
    );

    const body = await this.facebookRequest<FacebookUploadResponse>(
      `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(input.pageMetaId)}/message_attachments`,
      { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` }, body: form, signal: input.signal },
      'Facebook attachment upload',
      input.uploadId,
    );
    uploadDiagnostic(input.uploadId, 'facebook.attachment_upload.completed', {
      type: input.type,
      attachmentIdPresent: Boolean(body.attachment_id),
      aborted: input.signal?.aborted ?? false,
    });
    if (!body.attachment_id) {
      throw new BadGatewayException('Facebook did not return an attachment ID');
    }
    return { attachment_id: body.attachment_id };
  }

  async sendAttachmentMessage(input: {
    pageMetaId: string;
    customerPsid: string;
    attachmentId: string;
    messaging: FacebookMessagingPayload;
    type?: 'image' | 'file' | 'video' | 'audio';
    signal?: AbortSignal;
    uploadId?: string;
  }): Promise<{ message_id: string }> {
    const messaging = trustedMessaging(input.messaging);
    const mode = messagingMode(messaging);
    const { version, accessToken } = await this.getConfiguration(input.pageMetaId, mode);
    const body = await this.facebookRequest<FacebookSendResponse>(
      `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(input.pageMetaId)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: facebookSendBody(input.customerPsid, messaging, {
          attachment: {
            type: input.type ?? 'image',
            payload: { attachment_id: input.attachmentId },
          },
        }),
        signal: input.signal,
      },
      'Facebook attachment send',
      input.uploadId,
      mode,
    );
    if (!body.message_id) {
      throw new BadGatewayException('Facebook did not return a message ID', {
        errorCode: 'FACEBOOK_SEND_FAILED',
      });
    }
    return { message_id: body.message_id };
  }

  async sendImageMessage(input: { pageMetaId: string; customerPsid: string; attachmentId: string; messaging: FacebookMessagingPayload }) {
    return this.sendAttachmentMessage({ ...input, type: 'image' });
  }

  async sendFileMessage(input: { pageMetaId: string; customerPsid: string; attachmentId: string; messaging: FacebookMessagingPayload }) {
    return this.sendAttachmentMessage({ ...input, type: 'file' });
  }

  async sendVideoMessage(input: { pageMetaId: string; customerPsid: string; attachmentId: string; messaging: FacebookMessagingPayload }) {
    return this.sendAttachmentMessage({ ...input, type: 'video' });
  }

  async sendAudioMessage(input: { pageMetaId: string; customerPsid: string; attachmentId: string; messaging: FacebookMessagingPayload }) {
    return this.sendAttachmentMessage({ ...input, type: 'audio' });
  }

  async sendMultipleImages(input: {
    pageMetaId: string;
    customerPsid: string;
    attachmentIds: string[];
    messaging: FacebookMessagingPayload;
    signal?: AbortSignal;
    uploadId?: string;
  }) {
    const messaging = trustedMessaging(input.messaging);
    const mode = messagingMode(messaging);
    const { version, accessToken } = await this.getConfiguration(input.pageMetaId, mode);
    const body = await this.facebookRequest<FacebookSendResponse>(
      `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(input.pageMetaId)}/messages`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        signal: input.signal,
        body: facebookSendBody(input.customerPsid, messaging, {
          attachments: input.attachmentIds.map((attachment_id) => ({
            type: 'image',
            payload: { attachment_id },
          })),
        }),
      },
      'Facebook multiple-image send',
      input.uploadId,
      mode,
    );
    if (!body.message_id) throw new BadGatewayException('Facebook did not return a message ID', {
      errorCode: 'FACEBOOK_SEND_FAILED',
    });
    return { message_id: body.message_id };
  }

  private async getConfiguration(pageMetaId: string, mode: 'STANDARD' | 'HUMAN_AGENT', requireStoredToken = mode === 'HUMAN_AGENT') {
    const version = this.config.get<string>('FACEBOOK_GRAPH_VERSION');
    if (!version) {
      throw new ServiceUnavailableException('Facebook Page messaging is not configured');
    }
    const accessToken = await this.pageCredentials.resolve(pageMetaId, {
      requireStoredToken,
    });
    return { version, accessToken };
  }

  private async facebookRequest<T extends { error?: FacebookApiError }>(
    url: string,
    init: RequestInit,
    operation: string,
    uploadId?: string,
    messagingModeName?: 'STANDARD' | 'HUMAN_AGENT',
  ): Promise<T> {
    const event = facebookFailureEvent(operation);
    let response: Response;
    let body: T;
    try {
      uploadDiagnostic(uploadId, 'facebook.fetch.before', { operation, hasSignal: Boolean(init.signal), fetchSignalSource: init.signal ? 'composed_from_operation_signal' : 'timeout_only', aborted: init.signal?.aborted ?? false });
      const fetchSignal = init.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(15_000)])
        : AbortSignal.timeout(15_000);
      response = await fetch(url, {
        ...init,
        signal: fetchSignal,
      });
      uploadDiagnostic(uploadId, 'facebook.fetch.completed', { operation, aborted: init.signal?.aborted ?? false, fetchSignalAborted: fetchSignal.aborted });
      body = (await response.json()) as T;
    } catch (error) {
      uploadDiagnostic(uploadId, 'facebook.fetch.failed', { operation, sourceSignalAborted: init.signal?.aborted ?? false, error: error instanceof Error ? error.name : 'unknown' });
      this.handleTransportFailure(error, {
        signal: init.signal ?? undefined,
        operation,
        event,
        timeoutMessage: `${operation} timed out`,
        networkMessage: `Unable to complete ${operation}`,
        uploadId,
      });
    }
    if (!response.ok) {
      this.rejectFacebookResponse(response, body?.error, event, `${operation} was rejected`, messagingModeName);
    }
    return body;
  }

  private rejectFacebookResponse(
    response: Pick<Response, 'status'>,
    error: FacebookApiError | undefined,
    event: string,
    rejectedMessage: string,
    mode?: 'STANDARD' | 'HUMAN_AGENT',
  ): never {
    this.logFacebookFailure(event, response.status, error, mode);
    const kind = classifyFacebookSendError(error);
    if (mode === 'HUMAN_AGENT' && kind === 'FACEBOOK_MESSAGING_WINDOW_EXPIRED') {
      throw messagingPolicyException('FACEBOOK_HUMAN_AGENT_WINDOW_EXPIRED');
    }
    this.throwClassifiedFacebookError(kind, rejectedMessage);
  }

  private handleTransportFailure(
    error: unknown,
    input: {
      signal?: AbortSignal;
      operation: string;
      event: string;
      timeoutMessage: string;
      networkMessage: string;
      uploadId?: string;
      abortedEvent?: string;
    },
  ): never {
    if (input.signal?.aborted) {
      if (input.abortedEvent) {
        uploadDiagnostic(input.uploadId, input.abortedEvent, { aborted: true });
      }
      throw new FacebookRequestAbortedError(input.operation);
    }
    if (isTimeoutError(error)) {
      this.logTransportFailure(input.event, 'request_timeout');
      throw new GatewayTimeoutException(input.timeoutMessage, {
        errorCode: 'FACEBOOK_REQUEST_TIMEOUT',
      });
    }
    this.logTransportFailure(input.event, 'network_error');
    throw new BadGatewayException(input.networkMessage, {
      errorCode: 'FACEBOOK_SEND_FAILED',
    });
  }

  private logFacebookFailure(
    event: string,
    httpStatus: number,
    error: FacebookApiError | undefined,
    messagingModeName?: 'STANDARD' | 'HUMAN_AGENT',
  ) {
    this.logger.error(
      JSON.stringify({
        event,
        httpStatus,
        code: error?.code ?? null,
        subcode: error?.error_subcode ?? null,
        type: error?.type ?? null,
        message: sanitizeFacebookErrorMessage(error?.message) ?? null,
        fbtraceId: sanitizeFacebookErrorMessage(error?.fbtrace_id) ?? null,
        isTransient: error?.is_transient ?? null,
        messagingMode: messagingModeName ?? null,
      }),
    );
  }

  private logTransportFailure(event: string, reason: 'request_timeout' | 'network_error') {
    this.logger.error(
      JSON.stringify({
        event,
        httpStatus: null,
        code: null,
        subcode: null,
        type: null,
        message: reason,
        fbtraceId: null,
        isTransient: null,
      }),
    );
  }

  private throwClassifiedFacebookError(
    kind: Exclude<FacebookSendErrorCode, 'FACEBOOK_REQUEST_TIMEOUT'>,
    rejectedMessage: string,
  ): never {
    switch (kind) {
      case 'FACEBOOK_MESSAGING_WINDOW_EXPIRED':
        throw new UnprocessableEntityException(
          'Facebook messaging window has closed for this recipient',
          { errorCode: kind },
        );
      case 'FACEBOOK_HUMAN_AGENT_PERMISSION_REQUIRED':
        throw new UnprocessableEntityException(
          'Facebook denied Human Agent tag access for this app. Check Human Agent under Permissions and Features in the Meta App Dashboard.',
          { errorCode: kind },
        );
      case 'FACEBOOK_TOKEN_INVALID':
        throw new BadGatewayException(
          'The configured Facebook Page access token is invalid, expired, or not authorized for this Page',
          { errorCode: kind },
        );
      case 'FACEBOOK_PERMISSION_DENIED':
        throw new ForbiddenException(
          'Facebook denied permission for this Page request',
          { errorCode: kind },
        );
      case 'FACEBOOK_RECIPIENT_UNAVAILABLE':
        throw new UnprocessableEntityException(
          'This Facebook recipient cannot receive messages right now',
          { errorCode: kind },
        );
      case 'FACEBOOK_RATE_LIMITED':
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            message: 'Facebook is rate limiting Page messages',
            error: 'Too Many Requests',
            errorCode: kind,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      case 'FACEBOOK_SEND_FAILED':
        throw new BadGatewayException(rejectedMessage, { errorCode: kind });
    }
  }
}

function classifyFacebookSendError(
  error: FacebookApiError | undefined,
): Exclude<FacebookSendErrorCode, 'FACEBOOK_REQUEST_TIMEOUT'> {
  const code = error?.code;
  const subcode = error?.error_subcode;

  if (code === 10 && subcode !== undefined && MESSAGING_WINDOW_SUBCODES.has(subcode)) {
    return 'FACEBOOK_MESSAGING_WINDOW_EXPIRED';
  }

  if (code !== undefined && subcode !== undefined && HUMAN_AGENT_PERMISSION_SUBCODES.get(code) === subcode) {
    return 'FACEBOOK_HUMAN_AGENT_PERMISSION_REQUIRED';
  }

  if (
    code === 551 ||
    (code === 200 && subcode === 1545041) ||
    (code === 10 && subcode === 2018108) ||
    (code === 100 && (subcode === 2018001 || subcode === 2534014))
  ) {
    return 'FACEBOOK_RECIPIENT_UNAVAILABLE';
  }

  if (code === 190 || (code === 102 && (subcode === undefined || TOKEN_INVALID_SUBCODES.has(subcode)))) {
    return 'FACEBOOK_TOKEN_INVALID';
  }

  if (code !== undefined && RATE_LIMIT_CODES.has(code)) {
    return 'FACEBOOK_RATE_LIMITED';
  }

  if (isFacebookPermissionError(code, subcode)) {
    return 'FACEBOOK_PERMISSION_DENIED';
  }

  return 'FACEBOOK_SEND_FAILED';
}

function isFacebookPermissionError(code: number | undefined, subcode: number | undefined) {
  if (code === 3) return true;
  if (code === 10) return subcode === undefined || subcode === 1404170;
  if (code !== undefined && code >= 200 && code <= 299) return subcode !== 1545041;
  return false;
}

function facebookFailureEvent(operation: string) {
  switch (operation) {
    case 'Facebook attachment upload':
      return 'facebook.attachment_upload.failed';
    case 'Facebook attachment send':
      return 'facebook.attachment_send.failed';
    case 'Facebook multiple-image send':
      return 'facebook.multiple_image_send.failed';
    default:
      return 'facebook.request.failed';
  }
}

function trustedMessaging(messaging: FacebookMessagingPayload) {
  if (!isTrustedMessagingPayload(messaging)) {
    throw messagingPolicyException('FACEBOOK_HUMAN_AGENT_NOT_ELIGIBLE');
  }
  return messaging;
}

function messagingMode(messaging: FacebookMessagingPayload): 'STANDARD' | 'HUMAN_AGENT' {
  return messaging.messaging_type === 'MESSAGE_TAG' ? 'HUMAN_AGENT' : 'STANDARD';
}

function facebookSendBody(
  customerPsid: string,
  messaging: FacebookMessagingPayload,
  message: Record<string, unknown>,
) {
  return JSON.stringify({
    recipient: { id: customerPsid },
    ...messaging,
    message,
  });
}

function isTimeoutError(error: unknown, depth = 0): boolean {
  if (depth > 3 || !(error instanceof Error)) return false;
  if (error.name === 'TimeoutError') return true;
  return isTimeoutError(error.cause, depth + 1);
}

function sanitizeFacebookErrorMessage(message: string | undefined) {
  if (!message) return message;
  return message
    .replace(/\bEAA[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/(access_token|oauth_token|app_secret|client_secret)=[^&\s"']+/gi, '$1=[redacted]')
    .replace(/(signature(?:=|%3d))[a-f0-9]{64}/gi, '$1[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted]');
}
