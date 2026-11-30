import * as Blockly from "blockly";

/* =====================================================================
   Paste where the cursor is
   ---------------------------------------------------------------------
   The cross-tab copy/paste plugin's "Paste" menu item drops the block
   where the menu was opened, but its Ctrl/Cmd+V shortcut pastes it back
   where it was copied from — usually somewhere off screen. This swaps
   the shortcut for one that drops the block where the mouse currently
   is over the canvas.

   When the pointer isn't over the canvas (it left, or never arrived),
   the plugin's original behaviour is kept and the block goes back to
   where it was copied from.
   ===================================================================== */

const STASH_KEY = "blocklyStash";
const SHORTCUT_NAME = "paste";

/** workspace -> { cursor } in client (screen) coordinates. */
const pointers = new WeakMap();

function readStash() {
  let stash;
  try {
    stash = JSON.parse(localStorage.getItem(STASH_KEY));
  } catch {
    return null;
  }
  /* Older versions of the plugin stored only the block's state. */
  if (stash?.saveInfo)
    return {
      paster: Blockly.clipboard.BlockPaster.TYPE,
      blockState: stash.saveInfo,
      typeCounts: stash.typeCounts,
    };
  return stash?.paster ? stash : null;
}

function toWorkspaceCoordinate(workspace, point) {
  if (!point) return null;
  return Blockly.utils.svgMath.screenToWsCoordinates(
    workspace,
    new Blockly.utils.Coordinate(point.x, point.y),
  );
}

function pasteStash(workspace, point, typeErrorCallback) {
  const copyData = readStash();
  if (!copyData) return;

  const coordinate = toWorkspaceCoordinate(workspace, point);

  try {
    if (coordinate) Blockly.clipboard.paste(copyData, workspace, coordinate);
    else Blockly.clipboard.paste(copyData, workspace);
  } catch (error) {
    if (error instanceof TypeError && typeErrorCallback) typeErrorCallback();
    else throw error;
  }
}

/**
 * Replaces the paste shortcut the plugin registered. Call after
 * `CrossTabCopyPaste.init`.
 */
function overridePasteCallbacks(typeErrorCallback) {
  /* `getRegistry` hands back copies, so the shortcut is re-registered
     over itself. Its key mappings are stored separately and stay. */
  const shortcut =
    Blockly.ShortcutRegistry.registry.getRegistry()[SHORTCUT_NAME];
  if (shortcut) {
    const { keyCodes: _keyCodes, ...rest } = shortcut;
    Blockly.ShortcutRegistry.registry.register(
      {
        ...rest,
        callback: (workspace, e) => {
          e.preventDefault();
          /* From the flyout, paste into the main workspace. */
          const target = workspace.isFlyout ? workspace.targetWorkspace : workspace;
          if (!target) return false;
          pasteStash(target, pointers.get(target)?.cursor, typeErrorCallback);
          return true;
        },
      },
      true,
    );
  }
}

/**
 * Starts following the pointer over `workspace` and makes pasting use
 * it. Returns a function that stops following it.
 */
export default function enablePasteAtCursor(workspace, typeErrorCallback) {
  overridePasteCallbacks(typeErrorCallback);

  const target = workspace.getParentSvg();
  const state = { cursor: null };
  pointers.set(workspace, state);

  const onMove = (e) => {
    state.cursor = { x: e.clientX, y: e.clientY };
  };
  const onDown = (e) => {
    state.cursor = { x: e.clientX, y: e.clientY };
  };
  const onLeave = () => {
    state.cursor = null;
  };

  target.addEventListener("pointermove", onMove);
  target.addEventListener("pointerdown", onDown, true);
  target.addEventListener("contextmenu", onDown, true);
  target.addEventListener("pointerleave", onLeave);

  return () => {
    target.removeEventListener("pointermove", onMove);
    target.removeEventListener("pointerdown", onDown, true);
    target.removeEventListener("contextmenu", onDown, true);
    target.removeEventListener("pointerleave", onLeave);
    pointers.delete(workspace);
  };
}
