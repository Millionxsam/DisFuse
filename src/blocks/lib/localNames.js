/* =====================================================================
   Local variables: which ones exist where
   ---------------------------------------------------------------------
   A "count with" or "for each" loop makes one variable, and a function
   makes one for each of its inputs. Those only exist inside that loop or
   function, so they aren't workspace variables: they are names on the
   block that makes them, and the "local" blocks find theirs by looking
   outwards for the closest block that has that name.

   Loops and functions saved before this existed use workspace variables
   and are left exactly as they were. See ../localVariables.js.

   Nothing here imports Blockly, because src/elements uses it.
   ===================================================================== */

export const LOCAL_LOOPS = ["controls_for", "controls_forEach"];
const LOCAL_BLOCKS = ["local_get", "local_set"];

/** Names are the same whatever their case, as Blockly's variables are. */
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/** The local variables `block` makes for the blocks in its input `inputName`. */
function namesMadeBy(block, inputName) {
  if (block.localVariable_) return inputName === "DO" ? [block.getFieldValue("VAR")] : [];
  if (block.localInputs_) return block.arguments_;
  return [];
}

/** Every local variable `block` can use, closest first: [{ name, owner }]. */
export function localsAt(block) {
  const found = [];
  let child = block;
  let parent = child?.getParent();

  while (parent) {
    if (parent.getNextBlock() !== child) {
      for (const name of namesMadeBy(parent, parent.getInputWithBlock(child)?.name))
        if (!found.some((local) => same(local.name, name))) found.push({ name, owner: parent });
    }
    child = parent;
    parent = child.getParent();
  }

  return found;
}

/** The loop or function whose variable a "local" block uses, or null. */
export function localOwner(block) {
  const name = block.getFieldValue("name");
  return localsAt(block).find((local) => same(local.name, name))?.owner ?? null;
}

/** The "local" blocks using a variable `owner` makes: only `name`'s, when given. */
export function localUses(owner, name) {
  return owner
    .getDescendants(false)
    .filter(
      (block) =>
        LOCAL_BLOCKS.includes(block.type) &&
        (name === undefined || same(block.getFieldValue("name"), name)) &&
        localOwner(block) === owner,
    );
}

/**
 * The name a local variable has in the generated code. It never matches
 * a workspace variable's, so the two can be used side by side.
 */
export function localCodeName(generator, name) {
  return generator.nameDB_.getName(name, "LOCAL");
}
