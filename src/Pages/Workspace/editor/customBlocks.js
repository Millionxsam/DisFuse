import * as Blockly from "blockly";
import * as javascript from "blockly/javascript";
import { javascriptGenerator, Order } from "blockly/javascript";

import api, { data } from "../../../api/client.js";
import registerCustomBlocks from "../../../blocks/lib/registerCustomBlocks";
import {
  markBlockBuddyBlocks,
  markPackBlocks,
} from "../../../functions/templateBlocks.js";
import { packType } from "../../../builder/model/packs.js";
import { createBuilderPackBlocks } from "./builderPackBlocks.js";

const builderPacks = createBuilderPackBlocks({ Blockly, javascriptGenerator, Order });

/* =====================================================================
   Blocks that aren't ours
   ---------------------------------------------------------------------
   Two sources of user-defined blocks have to be registered before the
   workspace is injected, or a project using them won't load:

     - installed Workshop block packs, which belong to the signed-in user;
     - custom blocks made with BlockBuddy, which belong to the project's
       owner and to each of its collaborators — because a collaborator
       has to be able to open blocks the owner invented, and the other
       way round.

   Both were fetched inline in the page component, and the collaborators
   were fetched one at a time in an `await` loop — so a project with six
   collaborators waited on six round trips before Blockly was injected.
   ===================================================================== */

/** The Workshop packs a user has installed, of either kind. */
export async function loadBlockPacks(user, { signal } = {}) {
  const ids = user?.installedBlockPacks ?? [];
  if (!ids.length) return [];

  const results = await Promise.allSettled(
    ids.map((packId) => api.get(`/workshop/${packId}`, { signal }).then(data)),
  );

  /* A pack that has been deleted, or made private since it was
     installed, must not stop the project opening. Packs made for DisFuse
     Builder work here too: registerBlockPacks turns them into blocks. */
  return results
    .filter((result) => result.status === "fulfilled")
    .map((result) => result.value);
}

/**
 * Registers the blocks inside each installed pack. A block pack's blocks
 * are registered as they are; a builder pack's events, steps and values
 * become blocks first (./builderPackBlocks.js).
 *
 * Each definition is marked with the pack it came from, which is how a
 * template knows which packs it needs (see functions/templateBlocks.js).
 */
export function registerBlockPacks(packs = []) {
  for (const pack of packs) {
    if (packType(pack) === "builder") {
      try {
        const types = builderPacks.register(pack);
        markPackBlocks(pack._id, types.map((name) => ({ name })));
      } catch (error) {
        console.error(`Could not load the "${pack.name}" pack:`, error);
      }
      continue;
    }
    const latest = pack.versions?.[pack.versions.length - 1];
    registerCustomBlocks(latest?.blocks || []);
    markPackBlocks(pack._id, latest?.blocks || []);
  }
}



/**
 * Every BlockBuddy block this project might contain: the owner's, plus
 * each collaborator's.
 */
export async function loadProjectCustomBlocks(project, { signal } = {}) {
  const blocks = [...(project?.owner?.customBlocks || [])];
  const collaborators = project?.collaborators ?? [];

  if (collaborators.length) {
    const results = await Promise.allSettled(
      collaborators.map((id) =>
        api.get(`/users/${id}`, { signal }).then(data),
      ),
    );

    for (const result of results)
      if (result.status === "fulfilled")
        blocks.push(...(result.value.customBlocks || []));
  }

  return blocks;
}

/**
 * Defines custom blocks and their generators.
 *
 * The generator arrives as source code and is compiled here, which is
 * the same trust model the Workshop has always had: a block pack you
 * install, or a collaborator you invited, can run code in your editor.
 * A broken generator is skipped rather than allowed to stop the project
 * from opening.
 */
export function registerProjectCustomBlocks(customBlocks = []) {
  if (!customBlocks.length) return;

  const definitions = customBlocks
    .map((block) => block?.definition)
    .filter(Boolean);

  if (definitions.length) {
    try {
      Blockly.defineBlocksWithJsonArray(definitions);
      /* So "Save as template" can tell these apart from blocks anybody
         could load. */
      markBlockBuddyBlocks(definitions.map((definition) => definition.type));
    } catch (error) {
      console.error("Could not define custom blocks:", error);
    }
  }

  for (const customBlock of customBlocks) {
    if (!customBlock?.javascriptGenerator) continue;

    try {
      // eslint-disable-next-line no-new-func
      const define = new Function("javascript", customBlock.javascriptGenerator);
      define(javascript);
    } catch (error) {
      console.error(
        `Could not register the generator for a custom block:`,
        error,
      );
    }
  }
}
