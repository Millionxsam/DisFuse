import { useEffect, useMemo, useState } from "react";

import WorkspaceModal, { ModalError, ModalLoading } from "./WorkspaceModal.jsx";
import {
  blocksToSvg,
  downloadBlob,
  imageFileName,
  svgToPng,
} from "../../Pages/Workspace/editor/blocksImage.js";

import "../../styles/workspace/save-image-modal.css";

/* =====================================================================
   Save as Image
   ---------------------------------------------------------------------
   Opened from "Save as Image" on a block and "Save Workspace as Image"
   on the canvas. The picture is taken once, when the dialog opens, so
   the preview and the file are always the same image even if the blocks
   are edited behind the dialog.
   ===================================================================== */

/** PNGs are drawn at twice the size of the canvas at 100% zoom. */
const PNG_SCALE = 2;

const FORMATS = [
  {
    id: "png",
    label: "PNG",
    icon: "fa-solid fa-image",
    hint: "A picture you can paste anywhere",
  },
  {
    id: "svg",
    label: "SVG",
    icon: "fa-solid fa-bezier-curve",
    hint: "Stays sharp at any size",
  },
];

/**
 * @param {object} props
 * @param {{ blocks: Blockly.BlockSvg[], name?: string, whole?: boolean } | null} props.target
 *   what to draw — `whole` when it is every block on the workspace; the
 *   dialog is open while this is set
 */
export default function SaveImageModal({ target, onClose }) {
  const [image, setImage] = useState(null);
  const [error, setError] = useState(null);
  const [format, setFormat] = useState("png");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!target) return undefined;

    let cancelled = false;

    setImage(null);
    setError(null);

    blocksToSvg(target.blocks)
      .then((result) => {
        if (cancelled) return;
        if (result) setImage(result);
        else setError("There are no blocks to save.");
      })
      .catch(() => {
        if (!cancelled) setError("Couldn't make an image of these blocks.");
      });

    return () => {
      cancelled = true;
    };
  }, [target]);

  const previewUrl = useMemo(() => {
    if (!image) return null;
    return URL.createObjectURL(
      new Blob([image.svg], { type: "image/svg+xml;charset=utf-8" }),
    );
  }, [image]);

  useEffect(() => () => previewUrl && URL.revokeObjectURL(previewUrl), [
    previewUrl,
  ]);

  async function save() {
    if (!image) return;

    setSaving(true);
    setError(null);

    try {
      const blob =
        format === "svg"
          ? new Blob([image.svg], { type: "image/svg+xml;charset=utf-8" })
          : await svgToPng(image, PNG_SCALE);

      downloadBlob(blob, imageFileName(target?.name, format));
      onClose?.();
    } catch (saveError) {
      setError(saveError.message || "Couldn't save the image.");
    } finally {
      setSaving(false);
    }
  }

  const size =
    image &&
    (format === "png"
      ? `${Math.round(image.width * PNG_SCALE)} × ${Math.round(image.height * PNG_SCALE)} px`
      : `${image.width} × ${image.height}`);

  return (
    <WorkspaceModal
      open={Boolean(target)}
      onClose={onClose}
      icon="fa-solid fa-camera"
      title="Save as Image"
      subtitle={
        target?.whole
          ? "Download a picture of every block on this workspace"
          : "Download a picture of this block"
      }
      wide
      className="df-save-image"
      footer={
        <>
          <button
            type="button"
            className="df-modal-secondary"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="df-primary-btn"
            onClick={save}
            disabled={!image || saving}
          >
            <i
              className={
                saving
                  ? "fa-solid fa-circle-notch fa-spin"
                  : "fa-solid fa-download"
              }
              aria-hidden="true"
            />
            Download {format.toUpperCase()}
          </button>
        </>
      }
    >
      {error && <ModalError>{error}</ModalError>}

      <div className="df-save-image-preview">
        {previewUrl ? (
          <img src={previewUrl} alt="Preview of the image" />
        ) : (
          !error && <ModalLoading label="Drawing your blocks…" />
        )}
      </div>

      <div className="df-save-image-options">
        <div
          className="df-save-image-formats"
          role="radiogroup"
          aria-label="Format"
        >
          {FORMATS.map((option) => (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={format === option.id}
              className={`df-save-image-format${format === option.id ? " active" : ""}`}
              onClick={() => setFormat(option.id)}
            >
              <i className={option.icon} aria-hidden="true" />
              <span>
                <strong>{option.label}</strong>
                <small>{option.hint}</small>
              </span>
            </button>
          ))}
        </div>

        {size && <span className="df-save-image-size">{size}</span>}
      </div>
    </WorkspaceModal>
  );
}
