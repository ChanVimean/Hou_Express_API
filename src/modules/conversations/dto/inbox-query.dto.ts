import { IsEnum, IsOptional } from 'class-validator';
import { SalesStatus } from '../../../generated/prisma/enums.js';

export enum InboxAssignmentScope {
  INBOX = 'INBOX',
  MINE = 'MINE',
  UNASSIGNED = 'UNASSIGNED',
}

export enum CommunicationStatus {
  ALL = 'ALL',
  UNREAD = 'UNREAD',
  SEEN = 'SEEN',
  IGNORE = 'IGNORE',
}

export class InboxQueryDto {
  @IsOptional()
  @IsEnum(InboxAssignmentScope)
  assignment: InboxAssignmentScope = InboxAssignmentScope.INBOX;

  @IsOptional()
  @IsEnum(CommunicationStatus)
  communication: CommunicationStatus = CommunicationStatus.ALL;

  @IsOptional()
  @IsEnum(SalesStatus)
  salesStatus?: SalesStatus;
}
