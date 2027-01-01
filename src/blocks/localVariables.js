/* =====================================================================
   Local variables in loops and functions
   ---------------------------------------------------------------------
   "count with", "for each" and the function blocks are Blockly's own, and
   Blockly gives them workspace variables. This file lets them have local
   ones instead, which only exist inside them (see lib/localNames.js):

     - a loop has a text box for the variable's name, not a dropdown;
     - a function's inputs don't add workspace variables.

   Both are saved as `local: true` in the block's extra state. The toolbox
   makes blocks with it, and a block saved without it keeps its workspace
   variables, so existing projects work as they always have.
   ===================================================================== */

import * as Blockly from "blockly";
import { javascriptGenerator, Order } from "blockly/javascript";
import { LOCAL_LOOPS, localCodeName, localsAt, localUses } from "./lib/localNames.js";

/** Wraps `obj[key]` so `wrapper(original, ...args)` runs in its place. */
function wrap(obj, key, wrapper) {
  const original = obj[key];
  obj[key] = function (...args) {
    return wrapper.call(this, original, ...args);
  };
}

/** The right-click option that makes a block reading a local variable. */
function createGetOption(block, name) {
  return {
    enabled: true,
    text: Blockly.Msg.VARIABLES_SET_CREATE_GET.replace("%1", name),
    callback: Blockly.ContextMenu.callbackFactory(block, { type: "local_get", fields: { name } }),
  };
}

/* ---- The dropdown on the "local" blocks ---------------------------- */

/**
 * A dropdown of the local variables that exist where the block is. It
 * keeps its value when that variable isn't one of them, so moving a block
 * out of its loop for a moment doesn't change it; a warning shows instead.
 */
class FieldLocalDropdown extends Blockly.FieldDropdown {
  constructor() {
    super(function () {
      return this.localOptions_();
    });
  }

  localOptions_() {
    const names = localsAt(this.getSourceBlock()).map((local) => local.name);

    for (const value of [this.value_, this.pendingValue_])
      if (value && !names.some((name) => name === value)) names.push(value);

    return names.length ? names.map((name) => [name, name]) : [["variable", ""]];
  }

  static fromJson() {
    return new FieldLocalDropdown();
  }

  doClassValidation_(newValue) {
    if (typeof newValue !== "string" || !newValue) return null;

    /* Puts the new value in the cached options, where the dropdown looks
       up the text to show. */
    this.pendingValue_ = newValue;
    this.getOptions(false);
    this.pendingValue_ = null;

    return newValue;
  }
}

Blockly.fieldRegistry.register("field_local_dropdown", FieldLocalDropdown);

/* ---- Loops ---------------------------------------------------------- */

/** The name of a loop's variable. Renaming it renames the blocks using it. */
class FieldLoopVariable extends Blockly.FieldTextInput {
  constructor(name) {
    super(name, (value) => String(value).replace(/\s+/g, " ").trim() || null);
    this.setSpellcheck(false);
  }

  showEditor_(...args) {
    /* Found before typing starts: a half-typed name can match another
       loop's variable on the way. */
    this.uses_ = localUses(this.getSourceBlock());
    super.showEditor_(...args);
  }

  onFinishEditing_(value) {
    super.onFinishEditing_(value);
    for (const block of this.uses_ ?? [])
      if (!block.isDisposed()) block.setFieldValue(this.getValue(), "name");
    this.uses_ = null;
  }
}

LOCAL_LOOPS.forEach((type) => {
  const definition = Blockly.Blocks[type];

  /** Swaps the variable dropdown for a text box. */
  definition.useLocalVariable_ = function () {
    if (this.localVariable_) return;
    this.localVariable_ = true;

    const input = this.getField("VAR").getParentInput();
    const index = input.fieldRow.indexOf(this.getField("VAR"));
    input.removeField("VAR");
    input.insertFieldAt(index, new FieldLoopVariable(type === "controls_for" ? "i" : "item"), "VAR");
  };

  definition.saveExtraState = function () {
    return this.localVariable_ ? { local: true } : null;
  };
  definition.loadExtraState = function (state) {
    if (state?.local) this.useLocalVariable_();
  };
  definition.mutationToDom = function () {
    if (!this.localVariable_) return null;
    const mutation = Blockly.utils.xml.createElement("mutation");
    mutation.setAttribute("local", "true");
    return mutation;
  };
  definition.domToMutation = function (mutation) {
    if (mutation.getAttribute("local") === "true") this.useLocalVariable_();
  };

  wrap(definition, "init", function (original) {
    original.call(this);
    /* Added by a Blockly extension during init, so it's wrapped here. */
    wrap(this, "customContextMenu", function (menu, options) {
      if (!this.localVariable_) return menu.call(this, options);
      if (!this.isInFlyout && !this.isCollapsed())
        options.push(createGetOption(this, this.getFieldValue("VAR")));
    });
  });
});

const isNumber = Blockly.utils.string.isNumber;

/** Keeps a loop's setting in a variable of its own, so it's worked out once. */
function cached(generator, name, code) {
  const variable = generator.nameDB_.getDistinctName(name, Blockly.Names.NameType.VARIABLE);
  return [variable, `var ${variable} = ${code};\n`];
}

/* Blockly's code with the variable declared by the loop itself. Settings
   are always worked out before the loop: one may use an outer variable
   that has the same name as this loop's. */
wrap(javascriptGenerator.forBlock, "controls_for", function (original, block, generator) {
  if (!block.localVariable_) return original.call(this, block, generator);

  const i = localCodeName(generator, block.getFieldValue("VAR"));
  const [from, to, by] = [["FROM", "0"], ["TO", "0"], ["BY", "1"]].map(
    ([input, fallback]) => generator.valueToCode(block, input, Order.ASSIGNMENT) || fallback,
  );
  const body = generator.addLoopTrap(generator.statementToCode(block, "DO"), block);

  if (isNumber(from) && isNumber(to) && isNumber(by)) {
    const up = Number(from) <= Number(to);
    const step = Math.abs(Number(by));
    const next = step === 1 ? (up ? "++" : "--") : `${up ? " += " : " -= "}${step}`;
    return `for (let ${i} = ${from}; ${i} ${up ? "<=" : ">="} ${to}; ${i}${next}) {\n${body}}\n`;
  }

  const [start, startCode] = isNumber(from) ? [from, ""] : cached(generator, `${i}_start`, from);
  const [end, endCode] = isNumber(to) ? [to, ""] : cached(generator, `${i}_end`, to);
  const [step, stepCode] = cached(generator, `${i}_inc`, `Math.abs(${by})`);
  return (
    `${startCode}${endCode}${stepCode}if (${start} > ${end}) {\n  ${step} = -${step};\n}\n` +
    `for (let ${i} = ${start}; ${step} >= 0 ? ${i} <= ${end} : ${i} >= ${end}; ${i} += ${step}) {\n${body}}\n`
  );
});

wrap(javascriptGenerator.forBlock, "controls_forEach", function (original, block, generator) {
  if (!block.localVariable_) return original.call(this, block, generator);

  const item = localCodeName(generator, block.getFieldValue("VAR"));
  const list = generator.valueToCode(block, "LIST", Order.ASSIGNMENT) || "[]";
  const body = generator.addLoopTrap(generator.statementToCode(block, "DO"), block);
  const [listName, listCode] = cached(generator, `${item}_list`, list);
  const index = generator.nameDB_.getDistinctName(`${item}_index`, Blockly.Names.NameType.VARIABLE);

  return `${listCode}for (var ${index} in ${listName}) {\n  let ${item} = ${listName}[${index}];\n${body}}\n`;
});

/* ---- Functions ------------------------------------------------------ */

/** Stands in for a workspace variable where Blockly wants one. */
const placeholder = (name) => ({
  getName: () => name,
  getId: () => "",
  getType: () => "",
});
const PLACEHOLDERS = {
  getVariableById: () => null,
  getVariable: placeholder,
  createVariable: placeholder,
};

/**
 * Runs `run` with the workspace's variables out of reach. Blockly's
 * function blocks look up, and make, a workspace variable for each input;
 * this has them use a placeholder holding just the name.
 */
function withoutVariables(workspace, run) {
  const own = Object.getOwnPropertyDescriptor(workspace, "getVariableMap");
  workspace.getVariableMap = () => PLACEHOLDERS;
  try {
    return run();
  } finally {
    if (own) Object.defineProperty(workspace, "getVariableMap", own);
    else delete workspace.getVariableMap;
  }
}

/** Gear menus open on functions with local inputs. */
const localGearMenus = new WeakSet();

["procedures_defnoreturn", "procedures_defreturn"].forEach((type) => {
  const definition = Blockly.Blocks[type];

  wrap(definition, "init", function (original) {
    /* The Functions category makes its blocks without extra state. */
    this.localInputs_ = this.isInFlyout;
    original.call(this);
  });

  const load = (isLocal) =>
    function (original, state) {
      this.localInputs_ = isLocal(state);
      if (!this.localInputs_) return original.call(this, state);
      withoutVariables(this.workspace, () => original.call(this, state));
    };
  wrap(definition, "loadExtraState", load((state) => Boolean(state?.local)));
  wrap(definition, "domToMutation", load((mutation) => mutation.getAttribute("local") === "true"));

  wrap(definition, "saveExtraState", function (original, ...args) {
    const state = original.apply(this, args);
    if (!this.localInputs_) return state;
    return {
      ...(state ?? {}),
      ...(this.arguments_.length ? { params: this.arguments_.map((name) => ({ name })) } : {}),
      local: true,
    };
  });

  wrap(definition, "mutationToDom", function (original, ...args) {
    const mutation = original.apply(this, args);
    if (this.localInputs_) mutation.setAttribute("local", "true");
    return mutation;
  });

  /* Renaming an input in the gear menu renames the blocks using it. They
     are remembered by input while the menu is open: a half-typed name can
     match a loop's variable on the way. */
  definition.rememberUses_ = function (inputs) {
    for (const { id, name } of inputs) {
      const uses = this.inputUses_.get(id)?.uses ?? new Set();
      localUses(this, name).forEach((block) => uses.add(block));
      this.inputUses_.set(id, { name, uses });
    }
  };

  const inputsIn = (container) => {
    const inputs = [];
    let input = container.getInputTargetBlock("STACK");
    while (input && !input.isInsertionMarker()) {
      inputs.push({ id: input.id, name: input.getFieldValue("NAME") });
      input = input.getNextBlock();
    }
    return inputs;
  };

  wrap(definition, "decompose", function (original, workspace) {
    if (!this.localInputs_) return original.call(this, workspace);
    localGearMenus.add(workspace);
    const container = original.call(this, workspace);
    this.inputUses_ = new Map();
    this.rememberUses_(inputsIn(container));
    return container;
  });

  wrap(definition, "compose", function (original, container) {
    if (!this.localInputs_) return original.call(this, container);

    this.inputUses_ ??= new Map();
    this.rememberUses_([...this.inputUses_].map(([id, { name }]) => ({ id, name })));
    withoutVariables(this.workspace, () => original.call(this, container));

    for (const { id, name } of inputsIn(container)) {
      const known = this.inputUses_.get(id);
      if (known && known.name !== name)
        for (const block of known.uses) if (!block.isDisposed()) block.setFieldValue(name, "name");
      this.inputUses_.set(id, { name, uses: known?.uses ?? new Set() });
    }
  });

  wrap(definition, "customContextMenu", function (original, options) {
    if (!this.localInputs_ || this.isInFlyout) return original.call(this, options);

    /* Blockly's options, without the ones reading workspace variables. */
    const inputs = this.argumentVarModels_;
    this.argumentVarModels_ = [];
    try {
      original.call(this, options);
    } finally {
      this.argumentVarModels_ = inputs;
    }
    if (!this.isCollapsed())
      for (const name of this.arguments_) options.push(createGetOption(this, name));
  });

  wrap(javascriptGenerator.forBlock, type, function (original, block, generator) {
    const result = original.call(this, block, generator);
    if (!block.localInputs_) return result;

    /* The definition is stored on the generator rather than returned. */
    const name = generator.getProcedureName(block.getFieldValue("NAME"));
    const key = "%" + name;
    const start = `function ${name}(`;
    const code = generator.definitions_[key];
    const from = typeof code === "string" ? code.indexOf(start) : -1;
    if (from !== -1)
      generator.definitions_[key] =
        code.slice(0, from + start.length) +
        block.arguments_.map((input) => localCodeName(generator, input)).join(", ") +
        code.slice(code.indexOf(")", from));

    return result;
  });
});

wrap(Blockly.Blocks.procedures_mutatorarg, "validator_", function (original, name) {
  const workspace = this.getSourceBlock()?.workspace;
  if (!localGearMenus.has(workspace)) return original.call(this, name);
  return withoutVariables(workspace.getRootWorkspace(), () => original.call(this, name));
});

/* A call only needs its inputs' names. Any variables they have belong to
   the function's definition. */
["procedures_callnoreturn", "procedures_callreturn"].forEach((type) => {
  const definition = Blockly.Blocks[type];

  wrap(definition, "setProcedureParameters_", function (original, ...args) {
    return withoutVariables(this.workspace, () => original.apply(this, args));
  });

  /* Blockly makes the definition of a pasted call from this, when the
     workspace doesn't have one. */
  wrap(definition, "mutationToDom", function (original, ...args) {
    const mutation = original.apply(this, args);
    mutation.setAttribute("local", "true");
    return mutation;
  });
});

/** Adds the "local" blocks to the workspace's Functions category. */
export default function enableLocalVariables(workspace) {
  workspace.registerToolboxCategoryCallback(Blockly.Procedures.CATEGORY_NAME, (target) => {
    const contents = Blockly.Procedures.flyoutCategory(target);
    const calls = contents.findIndex((item) => item.type?.startsWith("procedures_call"));
    contents.splice(
      calls === -1 ? contents.length : calls,
      0,
      { kind: "block", type: "local_get", gap: 16 },
      { kind: "block", type: "local_set", gap: 24 },
    );
    return contents;
  });
}
