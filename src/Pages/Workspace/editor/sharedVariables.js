import * as Blockly from "blockly";

import {
  mergeVariableLists,
  readWorkspaceState,
  sameVariables,
  usesVariable,
  withVariables,
} from "../../../functions/sharedVariables.js";

/* =====================================================================
   Keeping every workspace's variables the same
   ---------------------------------------------------------------------
   The editor only has one workspace (tab) open, but the variables are
   the project's (see functions/sharedVariables.js). When one is made,
   renamed or deleted here, the change is written into every other tab
   of the same project or version, so the next tab opens with it.

   Deleting follows Blockly: it removes the variable and its uses. Uses
   in other tabs aren't on screen, so they're never deleted from here.
   A variable another tab still uses is kept, and the user is told where.

   The same pass is what converts an old project, whose tabs each had
   their own variables: run once when the project opens, it writes the
   merged set into every tab.
   ===================================================================== */

/** Blockly events that change a workspace's variables. */
export const VARIABLE_EVENTS = new Set([
  Blockly.Events.VAR_CREATE,
  Blockly.Events.VAR_DELETE,
  Blockly.Events.VAR_RENAME,
  "var_type_change",
]);

/** The variables of a live Blockly workspace, in their saved form. */
export function liveVariables(workspace) {
  return workspace
    .getVariableMap()
    .getAllVariables()
    .map((variable) => variable.save());
}

/** Quiet time, so the events of one action are shared in one pass. */
const SYNC_DELAY_MS = 100;

/**
 * @param {object}   options
 * @param {() => object}             options.getWorkspace     the live Blockly workspace
 * @param {() => string}             options.getCurrentId     the tab it is showing
 * @param {() => Promise<Array>}     options.fetchWorkspaces  every tab, as the server has it now
 * @param {(id: string, data: string) => Promise} options.saveWorkspace  writes another tab
 * @param {() => Promise}            options.saveCurrent      saves the open tab
 * @param {(kept: Array<{name: string, workspaces: string[]}>) => void} options.onKept
 */
export function createVariableSync({
  getWorkspace,
  getCurrentId,
  fetchWorkspaces,
  saveWorkspace,
  saveCurrent,
  onKept,
}) {
  let timer = null;
  /** Variables deleted since the last pass: id → saved form. */
  let deleted = new Map();
  let running = Promise.resolve();

  async function sync(removed) {
    const workspace = getWorkspace();
    if (!workspace) return;

    const currentId = String(getCurrentId() ?? "");
    const workspaces = (await fetchWorkspaces()) ?? [];
    const map = workspace.getVariableMap();

    /* A tab whose data can't be read is left exactly as it is. */
    const others = workspaces
      .filter((ws) => String(ws._id) !== currentId)
      .map((ws) => ({ ws, state: readWorkspaceState(ws.data) }))
      .filter(({ state }) => state);

    /* ---- Deleted here, but used in another tab: kept ----------------- */
    const kept = [];

    for (const variable of removed.values()) {
      /* Back already: undone, or deleted and made again. */
      if (map.getVariableById(variable.id)) continue;

      const users = others.filter(({ state }) =>
        usesVariable(state, variable.id),
      );
      if (!users.length) continue;

      /* Its name may have been taken in the meantime. */
      const restored = mergeVariableLists([
        liveVariables(workspace),
        [variable],
      ]).find((v) => v.id === variable.id);

      map.createVariable(restored.name, restored.type || "", restored.id);
      kept.push({
        name: restored.name,
        workspaces: users.map(({ ws }) => ws.name),
      });
    }

    const variables = liveVariables(workspace);
    const gone = new Set(
      [...removed.keys()].filter((id) => !map.getVariableById(id)),
    );

    /* ---- Every other tab gets the set --------------------------------- */
    for (const { ws, state } of others) {
      /* A tab keeps what it has that isn't here (a variable a
         collaborator just made, say) unless it was deleted here. Names
         from here win, which is how a rename reaches it. */
      const own = (state.variables ?? []).filter((v) => !gone.has(v.id));
      const next = mergeVariableLists([variables, own]);

      if (sameVariables(next, state.variables)) continue;

      await saveWorkspace(ws._id, JSON.stringify(withVariables(state, next)));
    }

    /* ---- And the open tab, if it was saved with its old set ---------- */
    const current = workspaces.find((ws) => String(ws._id) === currentId);
    const saved = readWorkspaceState(current?.data);

    if (saved && !sameVariables(variables, saved.variables))
      await saveCurrent();

    if (kept.length) onKept?.(kept);
  }

  function run() {
    const removed = deleted;
    deleted = new Map();

    running = running
      .catch(() => {})
      .then(() => sync(removed))
      .catch((error) =>
        console.error(
          "Couldn't share variable changes with the other workspaces:",
          error,
        ),
      );

    return running;
  }

  return {
    /** Call with every change event from the live workspace. */
    noteEvent(event) {
      if (!VARIABLE_EVENTS.has(event?.type)) return;

      if (event.type === Blockly.Events.VAR_DELETE && event.varId)
        deleted.set(event.varId, {
          id: event.varId,
          name: event.varName,
          ...(event.varType ? { type: event.varType } : {}),
        });

      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        run();
      }, SYNC_DELAY_MS);
    },

    /** Shares the variables now, e.g. to convert an old project. */
    sync: run,

    /** Finishes any pass due or running. Before leaving the tab. */
    async flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
        run();
      }

      await running;
    },

    dispose() {
      clearTimeout(timer);
      timer = null;
    },
  };
}
