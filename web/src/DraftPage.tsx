import { useEffect, useMemo, useRef, useState } from 'react';
import { documentImageIds, markdownDocument, type DraftNode } from '../../harness/desktop/src/draft.ts';
import {
  exportPdfHtml,
  type DocumentImage,
  type InvitationQr,
} from '../../packages/harness-core/vendor/desktop/document-export.ts';
import { resolveDocumentLayout } from '../../packages/harness-core/vendor/desktop/document-layout.ts';
import type { DocumentPresentation } from '../../packages/harness-core/vendor/desktop/document-presentation.ts';
import type { DocumentToolId } from '../../packages/harness-core/vendor/desktop/document-tools.ts';
import { invitationQrs } from './invitation-export.ts';
import { draftImages, type DraftImageLoader } from './draft-images.ts';
import { fontFaces, layoutOptions, type ExportChoice } from './DraftExport.tsx';

// On screen the page is drawn as an A4 sheet; print uses the page's own @page rules.
const SCREEN_PAGE = (garuda: boolean) =>
  `@media screen{html{background:#e7e5e0}body{width:21cm;min-height:29.7cm;margin:12px auto;padding:${
    garuda ? 1.5 : 2.5
  }cm 2cm 2cm 3cm;box-sizing:border-box;background:#fff;color:#000;box-shadow:0 1px 4px rgba(0,0,0,.25)}}`;

/** The draft as its A4 page: Garuda, letterhead, roles and font as the Word and PDF files lay them out. */
export function DraftPage({
  draft,
  richDocument,
  loadImage,
  documentTool,
  choice,
  presentation,
}: {
  draft: string;
  richDocument?: DraftNode;
  loadImage?: DraftImageLoader;
  documentTool?: DocumentToolId;
  choice: ExportChoice;
  presentation: DocumentPresentation;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const layout = resolveDocumentLayout(
    documentTool,
    choice.font === 'auto' ? undefined : choice.font,
    choice.garuda,
  );
  const documentWithImages = useMemo(
    () => richDocument ?? (draft.includes('step-asset:') ? markdownDocument(draft) : undefined),
    [draft, richDocument],
  );
  const hasImages = Boolean(documentWithImages && documentImageIds(documentWithImages).length);
  const [assets, setAssets] = useState<{ document: DraftNode; images?: Map<string, DocumentImage> }>();
  useEffect(() => {
    if (!documentWithImages || !hasImages) return;
    let active = true;
    void draftImages(documentWithImages, loadImage).then(
      (images) => {
        if (active) setAssets({ document: documentWithImages, images });
      },
      () => {
        if (active) setAssets({ document: documentWithImages });
      },
    );
    return () => {
      active = false;
    };
  }, [documentWithImages, hasImages, loadImage]);
  const { invitation } = presentation;
  const [qrs, setQrs] = useState<InvitationQr[]>([]);
  useEffect(() => {
    let active = true;
    setQrs([]);
    if (invitation)
      void invitationQrs(invitation).then(
        (drawn) => active && setQrs(drawn),
        () => {},
      );
    return () => {
      active = false;
    };
  }, [invitation]);
  const garuda = Boolean(invitation || layout.garudaHeightCm);
  const images = assets?.document === documentWithImages ? assets?.images : undefined;
  const html = useMemo(() => {
    if (hasImages && !images) return '';
    try {
      return exportPdfHtml(draft, {
        ...layoutOptions(documentTool, choice),
        document: richDocument,
        images,
        qrs,
        presentation,
        fontFaces: fontFaces(),
      }).replace('</style>', SCREEN_PAGE(garuda) + '</style>');
    } catch {
      return '';
    }
  }, [draft, richDocument, images, hasImages, documentTool, choice, presentation, qrs, garuda]);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    // Fit the 21 cm sheet to the pane's width.
    const fit = () => {
      const root = element.contentDocument?.documentElement;
      if (root) root.style.zoom = String(Math.min(1, element.clientWidth / (794 + 24)));
    };
    element.addEventListener('load', fit);
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => {
      element.removeEventListener('load', fit);
      observer.disconnect();
    };
  }, [html]);
  if (hasImages && !images)
    return (
      <p className="draft-page-empty muted">
        {assets?.document === documentWithImages ? 'โหลดรูปภาพของร่างไม่สำเร็จ' : 'กำลังโหลดรูปภาพของร่าง'}
      </p>
    );
  if (!html) return <p className="draft-page-empty muted">ร่างยาวเกินกว่าจะแสดงเป็นหน้ากระดาษ</p>;
  return (
    <iframe
      ref={frame}
      className="draft-page"
      title="ตัวอย่างหน้ากระดาษ"
      sandbox="allow-same-origin"
      srcDoc={html}
    />
  );
}
