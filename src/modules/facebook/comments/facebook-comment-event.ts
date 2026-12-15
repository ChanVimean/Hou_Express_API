export interface FacebookCommentAddedEvent {
  pageId: string;
  postId: string;
  commentId: string;
  parentId?: string;
  senderId?: string;
  senderName?: string;
  message?: string;
  createdTime?: string;
}
