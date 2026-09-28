export const workflowSpecIndexDocumentNotification =
  "workflow/specIndexDocument";

export interface WorkflowSpecIndexDocumentUpdate {
  readonly uri: string;
  /** Null means the document closed, so the server should use the saved file again. */
  readonly text: string | null;
}
