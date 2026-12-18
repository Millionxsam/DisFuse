import * as Blockly from "blockly";

/* =====================================================================
   Blocks as an image
   ---------------------------------------------------------------------
   "Save as Image" on a block and on the canvas. The blocks are already
   SVG on screen, so the image is a copy of their SVG: cloned, moved to
   start at the top-left corner, and given its own copy of every style
   the page's stylesheets were supplying — a lone .svg file has no access
   to those, and without them text renders black and fields lose their
   backgrounds. PNG is the same SVG drawn onto a canvas.
   ===================================================================== */

/** Empty space left around the blocks, in workspace units. */
const PADDING = 16;

/** The style properties Blockly's CSS sets on block parts. */
const STYLE_PROPERTIES = [
  "display",
  "visibility",
  "opacity",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-dasharray",
  "stroke-linecap",
  "stroke-linejoin",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "text-anchor",
  "dominant-baseline",
  "alignment-baseline",
  "white-space",
];

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";

/** Copies the computed style of each element onto its clone. */
function inlineStyles(source, clone) {
  const computed = window.getComputedStyle(source);
  const style = STYLE_PROPERTIES.map(
    (property) => `${property}:${computed.getPropertyValue(property)}`,
  ).join(";");

  clone.setAttribute("style", style);
  clone.removeAttribute("class");

  const sourceChildren = source.children;
  const cloneChildren = clone.children;

  for (let index = 0; index < sourceChildren.length; index++)
    inlineStyles(sourceChildren[index], cloneChildren[index]);
}

/** Hidden parts only make the file bigger. */
function dropHidden(element) {
  for (const child of [...element.children]) {
    if (/display:\s*none/.test(child.getAttribute("style") ?? ""))
      child.remove();
    else dropHidden(child);
  }
}

/** Reads a file as a data URL, so the image doesn't depend on links. */
async function toDataUrl(href) {
  const blob = await fetch(href).then((response) => {
    if (!response.ok) throw new Error(`${response.status}`);
    return response.blob();
  });

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/* An SVG drawn onto a canvas can't load anything from outside itself,
   so field images (icons, emoji) are embedded. One that can't be
   fetched is left as a link: the .svg still shows it in a browser. */
async function embedImages(svg) {
  const images = [...svg.querySelectorAll("image")];

  await Promise.all(
    images.map(async (image) => {
      const href =
        image.getAttribute("href") ?? image.getAttributeNS(XLINK_NS, "href");
      if (!href || href.startsWith("data:")) return;

      try {
        const dataUrl = await toDataUrl(new URL(href, location.href).href);
        image.removeAttributeNS(XLINK_NS, "href");
        image.setAttribute("href", dataUrl);
      } catch {
        /* Kept as a link. */
      }
    }),
  );
}

/**
 * An SVG image of the given top-level stacks, as they look on the canvas.
 *
 * A block includes everything inside it and below it in its stack, the
 * same as dragging it would move.
 *
 * @returns {Promise<{ svg: string, width: number, height: number } | null>}
 *   sizes in pixels at 100% zoom; null when there's nothing to draw
 */
export async function blocksToSvg(blocks) {
  const rendered = blocks.filter((block) => block?.rendered);
  if (!rendered.length) return null;

  const workspace = rendered[0].workspace;
  const parentSvg = workspace.getParentSvg();

  /* The selection outline shouldn't end up in the picture. */
  const selected = Blockly.getSelected();
  if (selected) Blockly.common.setSelected(null);

  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;

  const group = document.createElementNS(SVG_NS, "g");

  try {
    for (const block of rendered) {
      const bounds = block.getBoundingRectangle();

      left = Math.min(left, bounds.left);
      top = Math.min(top, bounds.top);
      right = Math.max(right, bounds.right);
      bottom = Math.max(bottom, bounds.bottom);

      const root = block.getSvgRoot();
      const clone = root.cloneNode(true);

      inlineStyles(root, clone);

      /* The root's own transform is its place on the canvas, in
         workspace units — the same units as the bounds above. A block
         that isn't top-level (a block's own menu, on a nested block) is
         placed by its parents' transforms instead, so it gets one from
         its position. */
      const { x, y } = block.getRelativeToSurfaceXY();
      clone.setAttribute("transform", `translate(${x}, ${y})`);

      group.appendChild(clone);
    }
  } finally {
    if (selected && !selected.isDeadOrDying?.())
      Blockly.common.setSelected(selected);
  }

  const width = Math.ceil(right - left + PADDING * 2);
  const height = Math.ceil(bottom - top + PADDING * 2);

  group.setAttribute(
    "transform",
    `translate(${PADDING - left}, ${PADDING - top})`,
  );

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("xmlns", SVG_NS);
  svg.setAttribute("xmlns:xlink", XLINK_NS);
  svg.setAttribute("width", width);
  svg.setAttribute("height", height);
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

  svg.appendChild(group);

  dropHidden(group);

  /* Patterns and filters the renderer refers to by id — the hatching on
     disabled blocks, for one. They live in the page's own <defs>, so the
     ones used are copied in. */
  const ids = new Set(
    [...group.querySelectorAll("[style]")].flatMap((element) =>
      [...element.getAttribute("style").matchAll(/url\(["']?#([^"')]+)/g)].map(
        (match) => match[1],
      ),
    ),
  );

  if (ids.size) {
    const defs = document.createElementNS(SVG_NS, "defs");

    for (const id of ids) {
      const definition = parentSvg.ownerDocument.getElementById(id);
      if (!definition) continue;

      const clone = definition.cloneNode(true);
      inlineStyles(definition, clone);
      clone.removeAttribute("style");
      defs.appendChild(clone);
    }

    svg.insertBefore(defs, group);
  }
  await embedImages(svg);

  return {
    svg: new XMLSerializer().serializeToString(svg),
    width,
    height,
  };
}

/** The largest side a PNG may have; browsers refuse bigger canvases. */
const MAX_PNG_SIDE = 16384;

/**
 * Draws an SVG from {@link blocksToSvg} onto a canvas.
 *
 * @param {number} scale pixels per workspace unit — 2 keeps text sharp
 */
export async function svgToPng({ svg, width, height }, scale = 2) {
  const fit = Math.min(scale, MAX_PNG_SIDE / width, MAX_PNG_SIDE / height);

  const url = URL.createObjectURL(
    new Blob([svg], { type: "image/svg+xml;charset=utf-8" }),
  );

  try {
    const image = new Image();
    image.decoding = "sync";

    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("Couldn't draw the blocks."));
      image.src = url;
    });

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * fit));
    canvas.height = Math.max(1, Math.round(height * fit));

    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);

    return await new Promise((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error("Couldn't make the PNG.")),
        "image/png",
      ),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A name that is safe to use as a file name. */
export function imageFileName(name, extension) {
  const base =
    String(name ?? "")
      .replace(/[\\/:*?"<>|]+/g, "")
      .trim() || "blocks";

  return `${base}.${extension}`;
}

/** Hands a finished file to the browser. */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");

  anchor.href = url;
  anchor.download = filename;
  anchor.click();

  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
