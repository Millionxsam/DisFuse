import * as Blockly from "blockly";

/* =====================================================================
   Finding a variable in a long list
   ---------------------------------------------------------------------
   Two places list every variable of the project, and both get long:

     - the Variables category of the toolbox, which Blockly builds
       itself. It is replaced here by the same contents with a search
       box and a sort menu on top;
     - the dropdown of a variable field, the menu that opens when a
       variable on a block is clicked. It gets a search box above its
       options.

   The search box in the toolbox is an HTML input inside the flyout's
   SVG (a foreignObject), added through a flyout inflater, so it scrolls
   with the blocks like any other item of the flyout.
   ===================================================================== */

const SEARCH_KIND = "variable_search";
const SORT_STORAGE_KEY = "dfVariableSort";

export const SORT_OPTIONS = [
  ["az", "A–Z"],
  ["za", "Z–A"],
  ["newest", "Newest"],
  ["oldest", "Oldest"],
];

/** What the toolbox's Variables category is filtered and sorted by. */
const state = {
  query: "",
  sort: readSort(),
};

function readSort() {
  try {
    const stored = localStorage.getItem(SORT_STORAGE_KEY);
    if (SORT_OPTIONS.some(([value]) => value === stored)) return stored;
  } catch {
    /* Private browsing: the default it is. */
  }
  return "az";
}

function writeSort(sort) {
  state.sort = sort;
  try {
    localStorage.setItem(SORT_STORAGE_KEY, sort);
  } catch {
    /* Remembered for this session only. */
  }
}

/** Case-insensitive "contains", ignoring surrounding spaces. */
export function matchesQuery(name, query) {
  const needle = String(query ?? "").trim().toLowerCase();
  if (!needle) return true;
  return String(name ?? "").toLowerCase().includes(needle);
}

/**
 * Variables in the chosen order. The variable map keeps them in the
 * order they were made, which is what "newest" and "oldest" go by.
 */
export function sortVariables(variables, sort) {
  const list = [...variables];
  switch (sort) {
    case "za":
      return list.sort((a, b) => Blockly.Variables.compareByName(b, a));
    case "newest":
      return list.reverse();
    case "oldest":
      return list;
    default:
      return list.sort(Blockly.Variables.compareByName);
  }
}

/* ---- The toolbox category ----------------------------------------- */

function variableFields(variable) {
  return { VAR: { name: variable.getName(), type: variable.getType() } };
}

/**
 * The Variables category: Blockly's own contents (create button, a
 * setter and a "change by" for the newest variable, a getter for each
 * variable) with the search box after the button, and the getters
 * filtered and sorted.
 */
function variableCategory(workspace) {
  workspace.registerButtonCallback("CREATE_VARIABLE", (button) => {
    Blockly.Variables.createVariableButtonHandler(button.getTargetWorkspace());
  });

  const all = workspace.getVariableMap().getVariablesOfType("");
  const contents = [
    {
      kind: "button",
      text: "%{BKY_NEW_VARIABLE}",
      callbackkey: "CREATE_VARIABLE",
    },
  ];

  if (!all.length) return contents;

  contents.push({ kind: SEARCH_KIND });

  const newest = all[all.length - 1];
  if (Blockly.Blocks.variables_set) {
    contents.push({
      kind: "block",
      type: "variables_set",
      gap: Blockly.Blocks.math_change ? 8 : 24,
      fields: variableFields(newest),
    });
  }
  if (Blockly.Blocks.math_change) {
    contents.push({
      kind: "block",
      type: "math_change",
      gap: 20,
      fields: variableFields(newest),
      inputs: {
        DELTA: { shadow: { type: "math_number", fields: { NUM: 1 } } },
      },
    });
  }

  const shown = sortVariables(
    all.filter((variable) => matchesQuery(variable.getName(), state.query)),
    state.sort,
  );

  if (!shown.length) {
    contents.push({
      kind: "label",
      text: `No variables match "${state.query.trim()}"`,
    });
  }

  for (const variable of shown) {
    contents.push({
      kind: "block",
      type: "variables_get",
      gap: 8,
      fields: variableFields(variable),
    });
  }

  return contents;
}

/* ---- The search box inside the flyout ------------------------------ */

/** The search box currently shown, so it can be refocused after a redraw. */
let currentBar = null;

/* Blockly closes the flyout as soon as focus leaves its own blocks and
   buttons. While the search box or the sort menu has focus, it holds
   Blockly's "ephemeral" focus, as its own dropdowns and text editors do,
   so the flyout stays open. It is given back when focus moves on. */
let returnFocus = null;
let redrawing = false;

function holdFocus(element, flyoutWorkspace) {
  const manager = Blockly.getFocusManager();
  if (returnFocus || manager.ephemeralFocusTaken()) return;
  /* Blockly keeps the flyout open for overlay UI only while the flyout
     is what has focus; focus may still be on the toolbox category. */
  if (manager.getFocusedTree() !== flyoutWorkspace) {
    manager.focusTree(flyoutWorkspace);
  }
  returnFocus = manager.takeEphemeralFocus(element);
}

function releaseFocus() {
  if (!returnFocus) return;
  const release = returnFocus;
  returnFocus = null;
  release(false);
}

const BAR_WIDTH = 240;
const BAR_HEIGHT = 34;

function stop(event) {
  event.stopPropagation();
}

/**
 * A flyout item holding the search input and the sort menu. Flyout
 * items only have to be placeable (IBoundedElement); it is left out of
 * keyboard navigation like a separator, since the input takes focus
 * itself.
 */
class VariableSearchBar {
  constructor(flyout) {
    this.flyout = flyout;
    this.x = 0;
    this.y = 0;

    const workspace = flyout.getWorkspace();
    const target = flyout.targetWorkspace;
    const colour =
      target?.getTheme?.()?.componentStyles?.flyoutForegroundColour || "#c6c6c6";

    this.svgGroup = Blockly.utils.dom.createSvgElement(
      Blockly.utils.Svg.G,
      { class: "dfVariableSearch" },
      workspace.getCanvas(),
    );
    const foreign = Blockly.utils.dom.createSvgElement(
      "foreignObject",
      { width: BAR_WIDTH, height: BAR_HEIGHT },
      this.svgGroup,
    );

    const row = document.createElement("div");
    row.className = "dfVariableSearchRow";
    row.style.color = colour;

    const input = document.createElement("input");
    input.type = "text";
    input.className = "dfVariableSearchInput";
    input.placeholder = "Search variables...";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.value = state.query;
    input.setAttribute("aria-label", "Search variables");

    const select = document.createElement("select");
    select.className = "dfVariableSearchSort";
    select.title = "Sort variables";
    select.setAttribute("aria-label", "Sort variables");
    for (const [value, label] of SORT_OPTIONS) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      select.append(option);
    }
    select.value = state.sort;

    /* The flyout would otherwise treat a press here as the start of a
       drag or a scroll, and Blockly's shortcuts would act on the keys. */
    for (const element of [input, select]) {
      for (const type of ["pointerdown", "mousedown", "touchstart", "keydown", "keyup", "keypress"]) {
        element.addEventListener(type, stop);
      }
      /* Before the press moves focus: Blockly reacts to focus leaving
         the flyout, which happens before the input's own focus event. */
      element.addEventListener("pointerdown", () => holdFocus(element, workspace));
      element.addEventListener("focus", () => holdFocus(element, workspace));
      element.addEventListener("blur", (event) => {
        if (redrawing) return;
        if (event.relatedTarget === input || event.relatedTarget === select) return;
        releaseFocus();
      });
    }

    input.addEventListener("input", () => {
      state.query = input.value;
      this.redraw(input.selectionStart);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && input.value) {
        event.preventDefault();
        state.query = "";
        this.redraw(0);
      }
    });
    select.addEventListener("change", () => {
      writeSort(select.value);
      this.redraw(null);
    });

    row.append(input, select);
    foreign.append(row);

    this.input = input;
    this.select = select;
    currentBar = this;
  }

  /** Rebuilds the flyout with the new filter, keeping the caret. */
  redraw(caret) {
    const target = this.flyout.targetWorkspace;
    const toolbox = target?.getToolbox?.();
    redrawing = true;
    try {
      if (toolbox?.refreshSelection) {
        toolbox.refreshSelection();
      } else {
        this.flyout.show(variableCategory(target));
      }
      if (!currentBar || currentBar === this) return;
      if (caret === null) {
        currentBar.select.focus({ preventScroll: true });
        return;
      }
      const input = currentBar.input;
      input.focus({ preventScroll: true });
      const position = Math.min(caret, input.value.length);
      input.setSelectionRange(position, position);
    } finally {
      redrawing = false;
    }
  }

  getBoundingRectangle() {
    return new Blockly.utils.Rect(
      this.y,
      this.y + BAR_HEIGHT,
      this.x,
      this.x + BAR_WIDTH,
    );
  }

  moveBy(dx, dy) {
    this.x += dx;
    this.y += dy;
    this.svgGroup.setAttribute("transform", `translate(${this.x},${this.y})`);
  }

  isNavigable() {
    return false;
  }

  getFocusableElement() {
    return this.input;
  }

  getFocusableTree() {
    return this.flyout.getWorkspace();
  }

  onNodeFocus() {}

  onNodeBlur() {}

  canBeFocused() {
    return false;
  }

  dispose() {
    if (currentBar === this) currentBar = null;
    if (!redrawing) releaseFocus();
    Blockly.utils.dom.removeNode(this.svgGroup);
  }
}

class VariableSearchInflater {
  load(_state, flyout) {
    return new Blockly.FlyoutItem(new VariableSearchBar(flyout), SEARCH_KIND);
  }

  gapForItem(_state, defaultGap) {
    return defaultGap;
  }

  disposeItem(item) {
    const element = item.getElement();
    if (element instanceof VariableSearchBar) element.dispose();
  }

  getType() {
    return SEARCH_KIND;
  }
}

/* ---- The variable field's dropdown --------------------------------- */

const RENAME_ID = "RENAME_VARIABLE_ID";
const DELETE_ID = "DELETE_VARIABLE_ID";

function addDropdownSearch(field) {
  const menu = field.menu_;
  const menuElement = menu?.getElement?.();
  if (!menu || !menuElement) return;

  const content = Blockly.DropDownDiv.getContentDiv();
  const items = menu.menuItems.filter(
    (item) => item instanceof Blockly.MenuItem,
  );
  const variableItems = items.filter((item) => {
    const value = item.getValue();
    return value !== RENAME_ID && value !== DELETE_ID;
  });

  const wrapper = document.createElement("div");
  wrapper.className = "dfVariableDropdownSearch";

  const input = document.createElement("input");
  input.type = "text";
  input.className = "dfVariableSearchInput";
  input.placeholder = "Search variables...";
  input.spellcheck = false;
  input.autocomplete = "off";
  input.setAttribute("aria-label", "Search variables");

  const empty = document.createElement("div");
  empty.className = "dfVariableDropdownEmpty";
  empty.textContent = "No variables match";
  empty.hidden = true;

  wrapper.append(input, empty);
  content.insertBefore(wrapper, content.firstChild);

  /* Match the menu's text, which is white or dark depending on the
     renderer. */
  const sample = menuElement.querySelector(".blocklyMenuItemContent");
  if (sample) wrapper.style.color = getComputedStyle(sample).color;

  /* Blockly sized and placed the dropdown for the menu alone. It now
     fits its contents (up to its maximum height) as they are filtered. */
  content.style.height = "";
  Blockly.DropDownDiv.repositionForWindowResize();

  /* Hovering the menu moves focus to it; typing still searches. */
  menuElement.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.length === 1 && event.key !== " ") input.focus();
    else if (event.key === "Backspace") input.focus();
  });

  function visibleVariables() {
    return variableItems.filter((item) => item.isEnabled());
  }

  function filter() {
    const query = input.value;
    for (const item of variableItems) {
      const show = matchesQuery(labelOf(item), query);
      item.setEnabled(show);
      const element = item.getElement();
      if (element) element.style.display = show ? "" : "none";
    }
    empty.hidden = visibleVariables().length > 0;
    menu.setHighlighted(null);
    menuElement.scrollTop = 0;
    Blockly.DropDownDiv.repositionForWindowResize();
  }

  input.addEventListener("input", filter);
  input.addEventListener("pointerdown", stop);
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const first = visibleVariables()[0];
      if (first) {
        menu.focus();
        menu.setHighlighted(first);
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      const first = visibleVariables()[0];
      if (!first) return;
      Blockly.DropDownDiv.hideIfOwner(field, true);
      field.onItemSelected_(menu, first);
    } else if (event.key === "Escape") {
      event.preventDefault();
      Blockly.DropDownDiv.hideIfOwner(field, true);
    }
  });

  input.focus({ preventScroll: true });
}

/** The text a menu item shows: the variable's name. */
function labelOf(item) {
  return item.getElement()?.textContent ?? "";
}

let registered = false;

/** Global patches: the flyout item kind and the variable dropdown. */
function registerOnce() {
  if (registered) return;
  registered = true;

  Blockly.registry.register(
    Blockly.registry.Type.FLYOUT_INFLATER,
    SEARCH_KIND,
    VariableSearchInflater,
  );

  const showEditor = Blockly.FieldVariable.prototype.showEditor_;
  Blockly.FieldVariable.prototype.showEditor_ = function (...args) {
    showEditor.apply(this, args);
    try {
      addDropdownSearch(this);
    } catch (error) {
      /* The dropdown still works without its search box. */
      console.error(error);
    }
  };
}

/**
 * Gives the workspace's Variables category a search box and sort menu,
 * and every variable dropdown a search box.
 */
export default function enableVariableSearch(workspace) {
  registerOnce();
  workspace.registerToolboxCategoryCallback(
    Blockly.Variables.CATEGORY_NAME,
    variableCategory,
  );
}
