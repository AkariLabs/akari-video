export interface PreviewSelectionTransform {
  x?: number;
  y?: number;
  scale?: number;
  scaleX?: number;
  scaleY?: number;
  rotate?: number;
}

export interface PreviewSelectionNode {
  id: string;
  parentId: string | null;
  kind: 'group' | 'bag' | 'leaf';
  label: string;
  transform: PreviewSelectionTransform;
  localTransform?: PreviewSelectionTransform;
  at?: number;
  duration?: number;
  motion?: unknown;
  keyframes?: unknown[];
  opacity?: number;
  emptyCanvas?: { at: number; duration: number; intent?: string };
  lazy?: boolean;
}

export interface PreviewElementSelectionFields {
  elementSelection: true;
  elements: Record<string, { style: Record<string, string> }>;
}

export function isPreviewElementSelectionSource(
  source: { html?: unknown; part?: unknown } | undefined,
  html?: string,
): boolean;
export function previewElementSelectionFields(
  source: { html?: unknown; part?: unknown; elements?: Record<string, { style: Record<string, string> }> } | undefined,
  html?: string,
): PreviewElementSelectionFields | null;
export function buildPreviewSelectionTree(
  internal: any,
  options?: {
    readHtml?: (reference: string, item?: any) => string;
    projectedOverlays?: any[];
    rawVersion?: unknown;
    defaultGroupLabel?: string;
  },
): PreviewSelectionNode[];
export function previewSelectionLockedIds(doc: any): string[];
