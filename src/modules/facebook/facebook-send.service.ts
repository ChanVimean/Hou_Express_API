import {
  BadGatewayException,
  ForbiddenException,
  GatewayTimeoutException,
  Injectable,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { uploadDiagnostic } from '../messages/upload-diagnostic.js';

type FacebookSendResponse = { recipient_id?: string; message_id?: string };
type FacebookUploadResponse = { attachment_id?: string };

/** Distinguishes an agent cancellation from provider and timeout failures. */
export class FacebookRequestAbortedError extends Error {
  constructor(operation: string) {
    super(`${operation} was aborted`);
    this.name = 'FacebookRequestAbortedError';
  }
}

@Injectable()
export class FacebookSendService {
  constructor(private readonly config: ConfigService) {}

  async sendMessage(input: {
    pageMetaId: string;
    customerPsid: string;
    text: string;
    signal?: AbortSignal;
    uploadId?: string;
  }): Promise<{ message_id: string }> {
    const version = this.config.get<string>('FACEBOOK_GRAPH_VERSION');
    const accessToken = this.config.get<string>('META_PAGE_ACCESS_TOKEN');

    if (!version || !accessToken) {
      throw new ServiceUnavailableException(
        'Facebook Page messaging is not configured',
      );
    }

    const url = `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(input.pageMetaId)}/messages`;
    uploadDiagnostic(input.uploadId, 'facebook.text_send.started', { aborted: input.signal?.aborted ?? false });

    let response: Response;
    let body: FacebookSendResponse & {
      error?: { code?: number; message?: string };
    };

    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          recipient: { id: input.customerPsid },
          messaging_type: 'RESPONSE',
          message: { text: input.text },
        }),
        signal: input.signal
          ? AbortSignal.any([input.signal, AbortSignal.timeout(10_000)])
          : AbortSignal.timeout(10_000),
      });
      uploadDiagnostic(input.uploadId, 'facebook.text_send.fetch_completed', { aborted: input.signal?.aborted ?? false });
      body = (await response.json()) as typeof body;
    } catch (error) {
      if (input.signal?.aborted) {
        uploadDiagnostic(input.uploadId, 'facebook.text_send.aborted', { aborted: true });
        throw new FacebookRequestAbortedError('Facebook text send');
      }
      if (error instanceof DOMException && error.name === 'TimeoutError') {
        throw new GatewayTimeoutException('Facebook send request timed out');
      }
      throw new BadGatewayException('Unable to reach Facebook Messenger');
    }

    if (!response.ok) {
      const code = body.error?.code;
      if (code === 10 || code === 200 || response.status === 403) {
        throw new ForbiddenException('Facebook rejected this Page message');
      }
      if (code === 551 || code === 2534014) {
        throw new UnprocessableEntityException(
          'Facebook messaging-window restriction prevents this reply',
        );
      }
      throw new BadGatewayException('Facebook rejected the message');
    }

    if (typeof body.message_id !== 'string' || !body.message_id) {
      throw new BadGatewayException('Facebook did not return a message ID');
    }

    return { message_id: body.message_id };
  }

  async uploadAttachment(input: {
    pageMetaId: string;
    buffer: Buffer;
    mimeType: string;
    fileName: string;
    type: 'image' | 'file' | 'video' | 'audio';
    signal?: AbortSignal;
    uploadId?: string;
  }): Promise<{ attachment_id: string }> {
    uploadDiagnostic(input.uploadId, 'facebook.attachment_upload.enter', { type: input.type, aborted: input.signal?.aborted ?? false });
    const { version, accessToken } = this.getConfiguration();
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
    uploadDiagnostic(input.uploadId, 'facebook.attachment_upload.completed', { attachmentIdPresent: Boolean(body.attachment_id), aborted: input.signal?.aborted ?? false });
    if (!body.attachment_id) {
      throw new BadGatewayException('Facebook did not return an attachment ID');
    }
    return { attachment_id: body.attachment_id };
  }

  async sendAttachmentMessage(input: {
    pageMetaId: string;
    customerPsid: string;
    attachmentId: string;
    type?: 'image' | 'file' | 'video' | 'audio';
    signal?: AbortSignal;
    uploadId?: string;
  }): Promise<{ message_id: string }> {
    const { version, accessToken } = this.getConfiguration();
    const body = await this.facebookRequest<FacebookSendResponse>(
      `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(input.pageMetaId)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          recipient: { id: input.customerPsid },
          messaging_type: 'RESPONSE',
          message: {
            attachment: {
              type: input.type ?? 'image',
              payload: { attachment_id: input.attachmentId },
            },
          },
        }),
        signal: input.signal,
      },
      'Facebook attachment send',
      input.uploadId,
    );
    if (!body.message_id) {
      throw new BadGatewayException('Facebook did not return a message ID');
    }
    return { message_id: body.message_id };
  }

  async sendImageMessage(input: { pageMetaId: string; customerPsid: string; attachmentId: string }) {
    return this.sendAttachmentMessage({ ...input, type: 'image' });
  }

  async sendFileMessage(input: { pageMetaId: string; customerPsid: string; attachmentId: string }) {
    return this.sendAttachmentMessage({ ...input, type: 'file' });
  }

  async sendVideoMessage(input: { pageMetaId: string; customerPsid: string; attachmentId: string }) {
    return this.sendAttachmentMessage({ ...input, type: 'video' });
  }

  async sendAudioMessage(input: { pageMetaId: string; customerPsid: string; attachmentId: string }) {
    return this.sendAttachmentMessage({ ...input, type: 'audio' });
  }

  async sendMultipleImages(input: {
    pageMetaId: string;
    customerPsid: string;
    attachmentIds: string[];
    signal?: AbortSignal;
    uploadId?: string;
  }) {
    const { version, accessToken } = this.getConfiguration();
    const body = await this.facebookRequest<FacebookSendResponse>(
      `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(input.pageMetaId)}/messages`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        signal: input.signal,
        body: JSON.stringify({
          recipient: { id: input.customerPsid },
          messaging_type: 'RESPONSE',
          message: {
            attachments: input.attachmentIds.map((attachment_id) => ({
              type: 'image',
              payload: { attachment_id },
            })),
          },
        }),
      },
      'Facebook multiple-image send',
      input.uploadId,
    );
    if (!body.message_id) throw new BadGatewayException('Facebook did not return a message ID');
    return { message_id: body.message_id };
  }

  private getConfiguration() {
    const version = this.config.get<string>('FACEBOOK_GRAPH_VERSION');
    const accessToken = this.config.get<string>('META_PAGE_ACCESS_TOKEN');
    if (!version || !accessToken) {
      throw new ServiceUnavailableException('Facebook Page messaging is not configured');
    }
    return { version, accessToken };
  }

  private async facebookRequest<T>(
    url: string,
    init: RequestInit,
    operation: string,
    uploadId?: string,
  ): Promise<T> {
    let response: Response;
    let body: T & { error?: { code?: number } };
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
      body = (await response.json()) as typeof body;
    } catch (error) {
      uploadDiagnostic(uploadId, 'facebook.fetch.failed', { operation, sourceSignalAborted: init.signal?.aborted ?? false, error: error instanceof Error ? error.name : 'unknown' });
      if (init.signal?.aborted) throw new FacebookRequestAbortedError(operation);
      if (error instanceof DOMException && error.name === 'TimeoutError') {
        throw new GatewayTimeoutException(`${operation} timed out`);
      }
      throw new BadGatewayException(`Unable to complete ${operation}`);
    }
    if (!response.ok) {
      if (body.error?.code === 10 || body.error?.code === 200 || response.status === 403) {
        throw new ForbiddenException('Facebook rejected this Page request');
      }
      if (body.error?.code === 551 || body.error?.code === 2534014) {
        throw new UnprocessableEntityException('Facebook messaging-window restriction prevents this reply');
      }
      throw new BadGatewayException(`${operation} was rejected`);
    }
    return body;
  }
}
