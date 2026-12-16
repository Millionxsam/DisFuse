import { withoutBackpack } from "./workspaceState.js";

/* =====================================================================
   Variables shared by every workspace of a project
   ---------------------------------------------------------------------
   A project's workspaces (its tabs) are one bot, so they share one set
   of variables, the way a single Blockly workspace does: a variable made
   in one tab can be picked in every other tab, and a variable called
   "count" is the same variable wherever it's used.

   Each tab still saves its blocks with Blockly's own format, so every
   tab's saved data carries the whole set. The set a tab opens with is
   the merge of what all of them carry, and changes made in the editor
   are written into every other tab (see
   Pages/Workspace/editor/sharedVariables.js).

   Projects made before this kept a separate set per tab, and two tabs
   could each have their own "count". Those were different variables in
   the generated code ("count" and "count2"), and a bot may depend on
   that, so merging never joins two variables into one: a name that's
   already taken gets a number, exactly as the code did before.
   ===================================================================== */

const typeOf = (variable) => variable?.type || "";
const nameKey = (variable) => `${typeOf(variable)}\u0000${String(variable?.name).toLowerCase()}`;

/**
 * One set of variables from several, in order. A variable keeps the name
 * the first list gives it; a different variable whose name is already
 * taken (Blockly compares names without case) is numbered instead.
 *
 * @param {Array<Array<{id: string, name: string, type?: string}>>} lists
 */
export function mergeVariableLists(lists = []) {
  const merged = [];
  const ids = new Set();
  const names = new Set();

  for (const list of lists) {
    for (const variable of Array.isArray(list) ? list : []) {
      if (!variable?.id || ids.has(variable.id)) continue;

      let name = String(variable.name ?? "");
      for (let i = 2; names.has(nameKey({ ...variable, name })); i++)
        name = `${variable.name}${i}`;

      ids.add(variable.id);
      names.add(nameKey({ ...variable, name }));
      merged.push({ ...variable, name });
    }
  }

  return merged;
}

/**
 * A workspace's saved data as an object, or null when it can't be read.
 * Empty data is an empty workspace, which is fine.
 */
export function readWorkspaceState(data) {
  if (data && typeof data === "object") return withoutBackpack(data);
  if (!data?.length) return {};

  try {
    const parsed = JSON.parse(data);
    return parsed && typeof parsed === "object" ? withoutBackpack(parsed) : null;
  } catch {
    return null;
  }
}

/** The variables a project's workspaces share, from their saved data. */
export function projectVariables(workspaces = []) {
  return mergeVariableLists(
    (workspaces ?? []).map((ws) => readWorkspaceState(ws?.data)?.variables),
  );
}

/** A workspace state carrying `variables` instead of its own. */
export function withVariables(state, variables) {
  const next = { ...(state || {}) };

  if (variables?.length) next.variables = variables;
  else delete next.variables;

  return next;
}

/** True when two variable lists hold the same variables, in any order. */
export function sameVariables(a = [], b = []) {
  const key = (v) => `${v.id}\u0000${typeOf(v)}\u0000${v.name}`;
  const left = new Set((a ?? []).map(key));
  const right = new Set((b ?? []).map(key));

  return left.size === right.size && [...left].every((k) => right.has(k));
}

/**
 * Whether any block in a saved workspace points at the variable. Blocks
 * refer to variables by ID, from their fields (`{ id }`) and, for some
 * blocks, from their extra state.
 */
export function usesVariable(state, variableId) {
  const seen = (value, isBlock) => {
    if (!value || typeof value !== "object") return false;
    if (Array.isArray(value)) return value.some((item) => seen(item, false));

    /* A block's own `id` is a block ID, not a variable. */
    if (!isBlock && value.id === variableId) return true;

    return Object.entries(value).some(([key, child]) =>
      seen(child, key === "block" || key === "shadow"),
    );
  };

  return (state?.blocks?.blocks ?? []).some((block) => seen(block, true));
}
