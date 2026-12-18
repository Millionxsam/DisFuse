import { useCallback, useEffect, useRef, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import * as Blockly from "blockly";
import { javascriptGenerator } from "blockly/javascript";
import Swal from "sweetalert2";

import "@blockly/toolbox-search";
import "../../fields/fieldColourHsvSliders";

import CodeView from "../../components/CodeView";
import LoadingAnim from "../../components/LoadingAnim";
import WorkspaceBar from "../../components/WorkspaceBar";
import WorkspaceTabs from "../../components/WorkspaceTabs";
import SecretsModal from "../../components/workspace/SecretsModal.jsx";
import InviteModal from "../../components/workspace/InviteModal.jsx";
import MessagePreview from "../../components/workspace/MessagePreview.jsx";
import { closeMessagePreview } from "../../components/workspace/messagePreviewStore.js";
import ModalPreview from "../../components/workspace/ModalPreview.jsx";
import { closeModalPreview } from "../../components/workspace/modalPreviewStore.js";
import TemplatesModal from "../../components/workspace/TemplatesModal.jsx";
import BuilderCopyModal from "../../components/workspace/BuilderCopyModal.jsx";
import SaveImageModal from "../../components/workspace/SaveImageModal.jsx";
import { createTemplateFlow } from "../../components/templates/templateDialogs.js";
import VersionControl from "../../components/VersionControl.jsx";

import api, { data, errorMessage } from "../../api/client.js";
import { userCache } from "../../cache.ts";
import getToolbox from "../../config/toolbox";
import joinServer from "../../functions/joinServer.js";
import modalThemeColor from "../../functions/modalThemeColor";
import registerContextMenus from "../../functions/registerContextMenus";
import { updateCode } from "../../functions/updateCode";
import { parseDfWorkspaceData } from "../../functions/dfFile";
import { setOtherWorkspaceBlocks } from "../../blocks/lib/databaseNames.js";
import {
  blockTypesIn,
  checkTemplateTypes,
  describeBlockedTypes,
  serializeBlocksAsTemplate,
} from "../../functions/templateBlocks.js";
import {
  createVersionWorkspace,
  getVersion,
  recallActiveVersion,
} from "../../api/versions.js";
import {
  mergeVariableLists,
  projectVariables,
  readWorkspaceState,
  sameVariables,
  withVariables,
} from "../../functions/sharedVariables.js";

import useAutosave from "./useAutosave.js";
import useBlocklyEditor from "./useBlocklyEditor.js";
import useProjectSession from "./useProjectSession.js";
import useVersionControl from "./useVersionControl.js";
import createPresenceLabels from "./editor/presenceLabels.js";
import exportProject from "./editor/exportProject.js";
import importTemplate from "./editor/importTemplate.js";
import {
  loadBlockPacks,
  loadProjectCustomBlocks,
  registerBlockPacks,
  registerProjectCustomBlocks,
} from "./editor/customBlocks.js";
import checkProject, { warnAboutBotToken } from "./editor/projectGuards.js";
import {
  VARIABLE_EVENTS,
  createVariableSync,
} from "./editor/sharedVariables.js";
import {
  askForFirstWorkspaceName,
  askToMigrateToSubWorkspaces,
  showWelcome,
} from "./editor/onboarding.js";

/* Every block definition and generator DisFuse ships. A side-effect
   import: each module registers itself with Blockly when it loads. */
import "../../blocks/index.js";

/* Blockly warns about this on every generated block when a generator
   runs outside a full code pass, which is most of what the editor does. */
const originalWarn = console.warn;
console.warn = function (...args) {
  if (
    typeof args[0] === "string" &&
    args[0].includes("CodeGenerator init was not called before blockToCode")
  )
    return;

  originalWarn(...args);
};

/* Every context menu item the editor registers. They live in Blockly's
   global registry, so they outlast the editor unless removed — and items
   like "Move to workspace" would then turn up on other canvases, such as
   the template builder, still writing into this project. */
const CONTEXT_MENU_IDS = [
  "previewMessage",
  "previewModal",
  "copyCode",
  "moveBlock",
  "mergeWorkspace",
  "toggleToolbox",
  "saveBlocksAsTemplate",
  "saveWorkspaceAsTemplate",
  "saveBlocksAsImage",
  "saveWorkspaceAsImage",
];

function unregisterContextMenus() {
  for (const id of CONTEXT_MENU_IDS)
    if (Blockly.ContextMenuRegistry.registry.getItem(id))
      Blockly.ContextMenuRegistry.registry.unregister(id);
}

const RESERVED_WORDS =
  "getCollection,getFromCollection,forEachCollection,Discord,moment,gamecord,discord_gamecord,easyjsondatabase,Database,client,databases,disfuseCooldowns,wait,process,emoji,channel,channels,member,members,user,users,guild,guilds,server,servers,modalSubmitInteraction,ForEachemojiInServer,interaction,int,scratchUserProfileInformation,errorButWithLengthyName,error,PollCreator,leavingMember,AddMember,AddServer,messageDeleted,messageReaction,messageSent,role,roles,createdThread,boostedMember,unboostedMember,boostedGuild,oldBoostLevel,newBoostLevel,lyrics,lyricsFinder,filePath,fs,readData,err,files,filterItem,localVar,newWebhook,captcha,Captcha,permsChannel,variable,list,disfuse,canvas,ctx,config,dotenv,lyrics_finder,@ddededodediamante/captcha-generator,axios,_napi_rs_canvas,response,_ddededodediamante_captcha_generator";

/* =====================================================================
   The workspace page
   ---------------------------------------------------------------------
   Composes the editor out of four hooks — the socket session, the
   Blockly workspace, autosave and Version Control — and owns the things
   that are genuinely page-level: which sub-workspace is open, the
   modals, the toolbar, and the handful of conditions that mean this
   project cannot be edited at all.

   This file used to be 1,942 lines, effectively all of it inside one
   `useEffect` with an eight-deep callback chain. The behaviour is the
   same; what changed is that each part of it can now be read on its own.
   ===================================================================== */

/** `workspaces` with one workspace's saved data replaced. */
function withWorkspaceData(workspaces, workspaceId, data) {
  return workspaces?.map((ws) =>
    String(ws._id) === String(workspaceId) ? { ...ws, data } : ws,
  );
}

/**
 * A workspace's saved data, to open with the variables every workspace
 * of the project shares instead of only its own.
 */
function withSharedVariables(data, workspaces) {
  const state = readWorkspaceState(data);
  /* Unreadable: loaded as it is, so the editor reports it. */
  if (!state) return data;

  const variables = mergeVariableLists([
    projectVariables(workspaces),
    state.variables,
  ]);

  return JSON.stringify(withVariables(state, variables));
}

/**
 * Whether any workspace was saved without the variables they all share:
 * a project from before they were shared, or one a variable change
 * didn't reach.
 */
function variablesOutOfStep(workspaces = []) {
  const shared = projectVariables(workspaces);

  return (workspaces ?? []).some((ws) => {
    const state = readWorkspaceState(ws.data);
    return state && !sameVariables(shared, state.variables);
  });
}

export default function Workspace() {
  const { projectId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const user = userCache.user;
  const [modalColors] = useState(() => modalThemeColor(user, false));

  /** "loading" → "preparing" → "editing", or "blocked" when it can't open. */
  const [phase, setPhase] = useState("loading");
  const [toolbox, setToolbox] = useState(null);
  const [blockPacks, setBlockPacks] = useState([]);
  /* The same list, for the context menus, which are registered once and
     would otherwise only ever see the packs there were at the time. */
  const blockPacksRef = useRef([]);
  const [secretsOpen, setSecretsOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [builderCopyOpen, setBuilderCopyOpen] = useState(false);
  /** The blocks "Save as Image" is drawing, while its dialog is open. */
  const [imageTarget, setImageTarget] = useState(null);
  /* What the toolbar shows. These used to be written into the DOM with
     `innerHTML` from two other files. */
  const [blockCount, setBlockCount] = useState(0);
  const [saveState, setSaveState] = useState("idle");
  const [savedAt, setSavedAt] = useState(null);

  /** The sub-workspace (tab) on screen. */
  const currentWorkspace = useRef({});
  /** Set once, so a re-render can't restart the whole setup. */
  const prepared = useRef(false);
  const presence = useRef(null);
  const toolboxVisible = useRef(true);
  /* The version being edited. A ref, and shared between the page,
     autosave and the Version Control panel, because autosave reads it at
     the moment of sending — a stale closure here would write one
     version's blocks into another. */
  const activeVersion = useRef(null);

  /* ---- The connection --------------------------------------------- */

  const session = useProjectSession(projectId, {
    onServerError: ({ error, fatal }) => {
      if (error === "You must be in the DisFuse server to use this feature")
        return joinServer(() => window.location.reload());

      if (fatal) console.error("Editor socket refused:", error);
    },
    onUserLeave: (leaving) => presence.current?.forget(leaving.id),
    /* Another device is taking over: get everything saved first. */
    onKicked: () => flushSaves(),
  });

  const project = session.project;
  const isOwner = project?.owner?.id === user?.id;

  /* ---- Saving ------------------------------------------------------ */

  /* Collaborating means every change has to reach the other side
     promptly, so the user's "changes until save" preference only applies
     when nobody else is in the project.

     `activeUsers` includes you, which is why this compares against 1
     rather than 0 — the old code checked `> 0` and so was always in
     collaborative mode, making the setting dead. */
  const collaborating = session.activeUsers.length > 1;
  const changesUntilSave = collaborating
    ? 1
    : Math.max(1, user?.settings?.optimization?.changesUntilSave ?? 3);

  const autosave = useAutosave({
    socket: session.socket,
    projectId,
    workspaceRef: currentWorkspace,
    versionRef: activeVersion,
    changesUntilSave,
    onSaving: () => setSaveState("saving"),
    onSaved: (saved) => {
      setSaveState("saved");
      setSavedAt(new Date().toLocaleTimeString([], { timeStyle: "short" }));

      if (!saved) return;

      session.setProject((current) => ({
        ...current,
        workspaces: saved.workspaces ?? current.workspaces,
        lastEdited: saved.lastEdited ?? current.lastEdited,
      }));

      if (activeVersion.current && saved.workspaces)
        activeVersion.current = {
          ...activeVersion.current,
          workspaces: saved.workspaces,
          updated: new Date().toISOString(),
        };
    },
    onError: (error) => {
      console.error("Autosave error:", error);
      setSaveState("error");

      if (error?.serverError === "This project is suspended")
        return Swal.fire({
          ...modalColors,
          title: "Project Suspended",
          icon: "error",
          html: `This project was detected to break our terms of service and has automatically been suspended for the reason:<br /><br />${
            error.reason ?? "None"
          }`,
          footer:
            '<a rel="noopener" target="_blank" href="https://discord.gg/Xwx4zkQcmJ">Join our Discord for support</a>',
          showConfirmButton: false,
          allowEscapeKey: false,
          allowOutsideClick: false,
        });

      /* A save that arrived before the socket had rejoined is not worth
         a modal — the session hook rejoins by itself and the next change
         saves normally. This is the case that used to produce a
         "Project does not exist" alert on a perfectly good project. */
      if (error?.rejoin || error?.timedOut) return;

      Swal.fire({
        ...modalColors,
        title: "Autosave Error",
        icon: "error",
        text: error?.message || String(error),
        showConfirmButton: true,
        confirmButtonText: "Reload",
      }).then((result) => {
        if (result.isConfirmed) window.location.reload();
      });
    },
  });

  /* ---- Variables every workspace shares ----------------------------- */

  /* Created once; what it calls is read from here on every render, so
     it never works with a stale project or version. */
  const syncDeps = useRef({});
  syncDeps.current = { autosave, session };

  const [variableSync] = useState(() =>
    createVariableSync({
      getWorkspace: () => editorWorkspace.current,
      getCurrentId: () => currentWorkspace.current?._id,
      fetchWorkspaces: async () =>
        activeVersion.current
          ? (await getVersion(projectId, activeVersion.current._id))
              ?.workspaces
          : (await api.get(`/projects/${projectId}`).then(data))?.workspaces,
      saveWorkspace: (workspaceId, workspaceData) => {
        const { autosave: saver, session: current } = syncDeps.current;

        /* Our copy of that tab has to have it too: switching tab on a
           Version Control project opens it from this copy. */
        current.setProject((project) => ({
          ...project,
          workspaces: withWorkspaceData(
            project.workspaces,
            workspaceId,
            workspaceData,
          ),
        }));

        if (activeVersion.current)
          activeVersion.current = {
            ...activeVersion.current,
            workspaces: withWorkspaceData(
              activeVersion.current.workspaces,
              workspaceId,
              workspaceData,
            ),
          };

        return saver.saveWorkspace(workspaceId, workspaceData);
      },
      saveCurrent: () => syncDeps.current.autosave.save(null),
      onKept: (kept) =>
        Swal.fire({
          ...modalColors,
          toast: true,
          position: "top-right",
          icon: "info",
          title: "Variable kept",
          text: kept
            .map(
              ({ name, workspaces }) =>
                `"${name}" is still used in ${workspaces
                  .map((ws) => `"${ws}"`)
                  .join(", ")}, so it wasn't deleted.`,
            )
            .join(" "),
          timer: 7000,
          timerProgressBar: true,
          showConfirmButton: false,
        }),
    }),
  );
  useEffect(() => () => variableSync.dispose(), [variableSync]);

  /** Everything waiting to be saved, saved. Before leaving a tab. */
  const flushSaves = useCallback(async () => {
    await variableSync.flush();
    await syncDeps.current.autosave.flush();
  }, [variableSync]);

  /* ---- The editor -------------------------------------------------- */

  /** The serialised top blocks of every workspace except the one on screen. */
  const otherWorkspaceBlocks = () =>
    (session.project?.workspaces ?? [])
      .filter((ws) => String(ws._id) !== String(currentWorkspace.current?._id))
      .flatMap((ws) => parseDfWorkspaceData(ws.data)?.blocks?.blocks ?? []);

  const editor = useBlocklyEditor({
    enabled: Boolean(toolbox),
    toolbox,
    settings: user?.settings?.workspace,
    optimization: user?.settings?.optimization,
    onProjectChange: (event) => {
      autosave.noteChange(event);
      variableSync.noteEvent(event);
    },
    onSelect: (blockId) => session.announceSelection(blockId),
    onAnyChange: () => presence.current?.onWorkspaceChange(),
    onHousekeeping: (workspace) =>
      setBlockCount(workspace.getAllBlocks(false).length),
    getOtherBlockTypes: () => blockTypesIn(otherWorkspaceBlocks()),
  });
  const editorWorkspace = useRef(null);
  editorWorkspace.current = editor.workspaceRef.current;

  /* The database dropdowns list databases created in any tab, not only
     the one on screen. */
  useEffect(() => {
    setOtherWorkspaceBlocks(otherWorkspaceBlocks);
  });
  useEffect(() => () => setOtherWorkspaceBlocks(null), []);

  /* ---- Opening a sub-workspace -------------------------------------- */

  const reloadContextMenus = useCallback(() => {
    /* `unregister` throws for an ID that was never registered, and the
       first call always is the first — nothing registers these menus
       before this runs. Unguarded, that throw escaped a render and took
       the whole editor down to a blank page. */
    unregisterContextMenus();

    /* A block moved or merged into another tab has to be in our copy of
       that tab too: on a Version Control project, switching tab opens it
       from this copy, and autosave would then write the old blocks back
       over the ones just moved there. */
    const withData = (workspaces, workspaceId, data) =>
      workspaces?.map((ws) =>
        String(ws._id) === String(workspaceId) ? { ...ws, data } : ws,
      );

    registerContextMenus(
      session.project,
      currentWorkspace.current,
      activeVersion.current?._id,
      (workspaceId, data) => {
        session.setProject((current) => ({
          ...current,
          workspaces: withData(current.workspaces, workspaceId, data),
        }));

        if (activeVersion.current)
          activeVersion.current = {
            ...activeVersion.current,
            workspaces: withData(
              activeVersion.current.workspaces,
              workspaceId,
              data,
            ),
          };
      },
    );

    /* Registered here rather than in registerContextMenus so the menu
       item and the toolbar button share one idea of whether the toolbox
       is showing. */
    Blockly.ContextMenuRegistry.registry.register({
      displayText: "Toggle Toolbox",
      scopeType: Blockly.ContextMenuRegistry.ScopeType.WORKSPACE,
      preconditionFn: () => "enabled",
      id: "toggleToolbox",
      callback: (scope) => toggleToolbox(scope.workspace),
    });

    /* A copy of some blocks, as the start of a new template. The template
       isn't linked to this project in either direction: it opens in its
       own builder, and editing one never changes the other. */
    Blockly.ContextMenuRegistry.registry.register({
      id: "saveBlocksAsTemplate",
      displayText: "Save as Template",
      scopeType: Blockly.ContextMenuRegistry.ScopeType.BLOCK,
      preconditionFn: (scope) =>
        scope.block && !scope.block.workspace?.isFlyout ? "enabled" : "hidden",
      callback: (scope) => saveAsTemplate([scope.block], scope.block.workspace),
    });

    Blockly.ContextMenuRegistry.registry.register({
      id: "saveWorkspaceAsTemplate",
      displayText: "Save Workspace as Template",
      scopeType: Blockly.ContextMenuRegistry.ScopeType.WORKSPACE,
      preconditionFn: (scope) =>
        scope.workspace?.getTopBlocks(false).length ? "enabled" : "disabled",
      callback: (scope) =>
        saveAsTemplate(
          scope.workspace.getTopBlocks(true),
          scope.workspace,
          currentWorkspace.current?.name,
        ),
    });

    /* A picture of the blocks, as PNG or SVG. */
    Blockly.ContextMenuRegistry.registry.register({
      id: "saveBlocksAsImage",
      displayText: "Save as Image",
      scopeType: Blockly.ContextMenuRegistry.ScopeType.BLOCK,
      preconditionFn: (scope) =>
        scope.block && !scope.block.workspace?.isFlyout ? "enabled" : "hidden",
      callback: (scope) =>
        setImageTarget({
          blocks: [scope.block],
          name: currentWorkspace.current?.name || project?.name,
        }),
    });

    Blockly.ContextMenuRegistry.registry.register({
      id: "saveWorkspaceAsImage",
      displayText: "Save Workspace as Image",
      scopeType: Blockly.ContextMenuRegistry.ScopeType.WORKSPACE,
      preconditionFn: (scope) =>
        scope.workspace?.getTopBlocks(false).length ? "enabled" : "disabled",
      callback: (scope) =>
        setImageTarget({
          blocks: scope.workspace.getTopBlocks(true),
          name: currentWorkspace.current?.name || project?.name,
          whole: true,
        }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.project]);

  const toggleToolbox = useCallback((workspace) => {
    toolboxVisible.current = !toolboxVisible.current;
    workspace.getToolbox()?.setVisible(toolboxVisible.current);
    workspace.resize();
  }, []);

  /**
   * Opens a sub-workspace and makes it the one autosave writes to.
   *
   * `keepCurrent` is for the case where the tab list changed underneath
   * us but the open tab is still there — renaming a workspace shouldn't
   * reload its blocks.
   */
  const openWorkspace = useCallback(
    async (workspaces, { keepCurrent = false, index = null } = {}) => {
      const list = workspaces ?? session.project?.workspaces ?? [];

      if (!list.length) {
        /* Nothing to open: a brand new project, or a version created
           empty. The load path knows how to ask for a first workspace. */
        window.location.reload();
        return;
      }

      const target =
        index !== null
          ? list[index]
          : (list.find(
              (ws) => String(ws._id) === String(currentWorkspace.current?._id),
            ) ?? list[0]);

      if (!target) return;

      const staying =
        keepCurrent &&
        String(target._id) === String(currentWorkspace.current?._id);

      currentWorkspace.current = target;

      setSearchParams(
        (params) => {
          params.set("id", String(target._id));
          return params;
        },
        { replace: true },
      );

      reloadContextMenus();

      if (!staying) {
        /* Block ids are per-workspace, so a preview left open would be
           pointing at a block that is no longer on the canvas. */
        closeMessagePreview();
        closeModalPreview();
        editor.loadBlocks(withSharedVariables(target.data, list));

        if (variablesOutOfStep(list)) variableSync.sync();
      }
    },
    [
      editor,
      reloadContextMenus,
      session.project,
      setSearchParams,
      variableSync,
    ],
  );

  /** Switching tab, from the tab bar. */
  const loadTab = useCallback(
    async (index) => {
      await flushSaves();

      if (activeVersion.current) {
        await openWorkspace(session.project?.workspaces, { index });
        return;
      }

      /* On the old system the tab bar can have changed the workspaces on
         the server (adding or renaming one), so read them back. */
      try {
        const fresh = await api.get(`/projects/${projectId}`).then(data);

        session.setProject((current) => ({
          ...current,
          workspaces: fresh.workspaces,
        }));

        await openWorkspace(fresh.workspaces, { index });
      } catch (error) {
        console.error(error);

        Swal.fire({
          ...modalColors,
          title: "Couldn't switch workspace",
          icon: "error",
          text: errorMessage(error, "Please reload the page and try again."),
        });
      }
    },
    [flushSaves, modalColors, openWorkspace, projectId, session],
  );

  /* ---- Version Control ---------------------------------------------- */

  const versions = useVersionControl({
    projectId,
    activeVersion,
    flushAutosave: flushSaves,
    openWorkspace,
    setProject: session.setProject,
    setSearchParams,
    modalColors,
  });

  /* ---- Opening the project ------------------------------------------- */

  useEffect(() => {
    if (session.status !== "ready" || prepared.current) return;
    if (!project || !user) return;

    prepared.current = true;

    let cancelled = false;

    async function prepare() {
      /* ---- Reasons this project can't be edited ------------------- */
      const blocked = await checkProject({
        project,
        user,
        isOwner,
        modalColors,
      });

      if (blocked) {
        setPhase("blocked");

        if (blocked.to === "/projects" && !blocked.replace)
          window.location.replace("/projects");
        else navigate(blocked.to, { replace: true });

        return;
      }

      /* Not a blocking condition — the editor opens either way — so this
         runs without being awaited. */
      warnAboutBotToken({ project, isOwner, modalColors }).then((redirect) => {
        if (redirect && !cancelled) navigate(redirect.to, { replace: true });
      });

      setPhase("preparing");

      /* ---- Blocks that aren't ours -------------------------------- */
      const [packs, custom] = await Promise.all([
        loadBlockPacks(user),
        loadProjectCustomBlocks(project),
      ]);

      if (cancelled) return;

      registerBlockPacks(packs);
      registerProjectCustomBlocks(custom);
      blockPacksRef.current = packs;
      setBlockPacks(packs);

      javascriptGenerator.addReservedWords(RESERVED_WORDS);

      /* ---- Which save system, and which version ------------------- */
      let active = null;

      try {
        active = await versions.initialise(project, {
          requestedVersionId: searchParams.get("v"),
          remembered: recallActiveVersion(projectId),
          canManage: isOwner,
        });
      } catch (error) {
        console.error(error);
        setPhase("blocked");

        await Swal.fire({
          ...modalColors,
          title: "Couldn't open this version",
          text: "We couldn't load this project's version data. Please reload the page and try again.",
          icon: "error",
          confirmButtonText: "Reload",
          allowEscapeKey: false,
          allowOutsideClick: false,
        });

        window.location.reload();
        return;
      }

      if (cancelled) return;

      const workspaces = active ? active.workspaces || [] : project.workspaces;

      /* ---- Projects with no sub-workspaces yet -------------------- */
      if (project.data?.length && !workspaces?.length && !active) {
        const name = await askToMigrateToSubWorkspaces(modalColors);
        if (!name) return;

        await api.post(`/projects/${projectId}/workspaces`, {
          name,
          data: project.data,
        });

        window.location.reload();
        return;
      }

      if (!workspaces?.length) {
        const name = await askForFirstWorkspaceName(active?.name, modalColors);
        if (!name) return;

        if (active)
          await createVersionWorkspace(projectId, active._id, { name });
        else await api.post(`/projects/${projectId}/workspaces`, { name });

        window.location.reload();
        return;
      }

      /* ---- Which tab is open -------------------------------------- */
      const requested = searchParams.get("id");
      currentWorkspace.current =
        workspaces.find((ws) => String(ws._id) === requested) ?? workspaces[0];

      if (String(currentWorkspace.current._id) !== requested)
        setSearchParams(
          (params) => {
            params.set("id", String(currentWorkspace.current._id));
            return params;
          },
          { replace: true },
        );

      setToolbox(getToolbox(packs, user));
      setPhase("editing");
    }

    prepare().catch((error) => {
      console.error(error);
      setPhase("blocked");

      Swal.fire({
        ...modalColors,
        title: "Project Error",
        text: errorMessage(
          error,
          "There was an error while loading this project!",
        ),
        icon: "error",
      });
    });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.status, project, user]);

  /* ---- Once Blockly exists ------------------------------------------- */

  useEffect(() => {
    if (!editor.ready || phase !== "editing") return undefined;

    const workspace = editor.workspaceRef.current;

    autosave.attach(workspace);

    presence.current = createPresenceLabels(workspace);
    presence.current.setUsers(session.activeUsers);

    editor.loadBlocks(
      withSharedVariables(
        currentWorkspace.current?.data,
        session.project?.workspaces,
      ),
    );

    /* The bot token used to be a block. It now lives in project settings,
       and any left over in an old project would generate a second login. */
    for (const block of workspace.getAllBlocks(false))
      if (block.type === "main_token") block.dispose(false, false);

    reloadContextMenus();

    /* Converts a project whose workspaces each had their own variables. */
    if (variablesOutOfStep(session.project?.workspaces)) variableSync.sync();

    updateCode(workspace, session.project, currentWorkspace.current._id).catch(
      (error) => console.error("Could not generate code:", error),
    );

    showWelcome(modalColors);

    return () => {
      presence.current?.dispose();
      presence.current = null;
      unregisterContextMenus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor.ready, phase]);

  /* Collaborator names and avatars for the labels. */
  useEffect(() => {
    presence.current?.setUsers(session.activeUsers);
  }, [session.activeUsers]);

  /* ---- Replaying other people's changes ------------------------------ */

  useEffect(() => {
    const socket = session.socket;
    if (!socket) return undefined;

    function onRemoteUpdate({ workspaceId, event, versionId }) {
      /* Somebody else's change only belongs on this screen if they are
         editing the same workspace of the same version. Replaying a
         change made in another version would quietly mix two snapshots
         together — which is the one thing versions exist to prevent. */
      if (String(versionId ?? "") !== String(activeVersion.current?._id ?? ""))
        return;

      if (String(currentWorkspace.current._id) !== String(workspaceId)) {
        /* Except variables, which every workspace shares. */
        if (!VARIABLE_EVENTS.has(event?.type)) return;

        /* A variable still used here isn't deleted from another tab. */
        const workspace = editor.workspaceRef.current;
        if (
          event.type === Blockly.Events.VAR_DELETE &&
          workspace &&
          Blockly.Variables.getVariableUsesById(workspace, event.varId).length
        )
          return;
      }

      editor.applyRemoteEvent(event);
    }

    function onRemoteSelect({ user: who, blockId }) {
      presence.current?.select(who.id, blockId);
    }

    socket.on("projectUpdate", onRemoteUpdate);
    socket.on("blockSelect", onRemoteSelect);

    return () => {
      socket.off("projectUpdate", onRemoteUpdate);
      socket.off("blockSelect", onRemoteSelect);
    };
  }, [editor, session.socket]);

  /* ---- Failing to open ------------------------------------------------ */

  useEffect(() => {
    if (session.status !== "error" || !session.error) return;

    const error = session.error;

    if (error === "You have already joined this project")
      return void Swal.fire({
        ...modalColors,
        title: "Already in Project",
        icon: "info",
        text: "You're already part of this project from another tab or device. You can open it here instead, which saves and closes it on the other device.",
        showDenyButton: true,
        confirmButtonText: "Open Here Instead",
        denyButtonText: "Back to Projects",
        allowEscapeKey: false,
        allowOutsideClick: false,
      }).then((result) => {
        if (result.isConfirmed) return session.takeover();
        window.location.replace("/projects");
      });

    if (error === "This project was opened on another device") {
      setPhase("blocked");

      return void Swal.fire({
        ...modalColors,
        title: "Opened Elsewhere",
        icon: "info",
        text: "This project was opened on another device, so it was closed here. Your changes were saved.",
        confirmButtonText: "Back to Projects",
        allowEscapeKey: false,
        allowOutsideClick: false,
      }).then(() => window.location.replace("/projects"));
    }

    /* Every other join failure used to fall through with no `return`, so
       the page carried on with an error object where the project should
       be, threw on `project.owner.id`, and left the user on a loading
       spinner with no explanation at all. */
    setPhase("blocked");

    Swal.fire({
      ...modalColors,
      title:
        error === "Project does not exist"
          ? "Project Not Found"
          : "Can't open this project",
      icon: "error",
      text:
        error === "Project does not exist"
          ? "This project no longer exists. It may have been deleted."
          : error,
      confirmButtonText: "Back to Projects",
      allowEscapeKey: false,
      allowOutsideClick: false,
    }).then(() => window.location.replace("/projects"));
  }, [modalColors, session.error, session.status, session.takeover]);

  /* ---- Toolbar -------------------------------------------------------- */

  const handleExport = useCallback(
    () =>
      exportProject({
        workspace: editor.workspaceRef.current,
        project: session.project,
        projectId,
        activeVersion: activeVersion.current,
        versions: versions.versionsRef.current,
        currentWorkspaceId: currentWorkspace.current._id,
        blockPacks,
        modalColors,
      }),
    [blockPacks, editor, modalColors, projectId, session.project, versions],
  );

  const handleShowCode = useCallback(async () => {
    await updateCode(
      editor.workspaceRef.current,
      session.project,
      currentWorkspace.current._id,
    );

    const view = document.querySelector(".code-view");
    if (view) view.style.display = "flex";
  }, [editor, session.project]);

  /* ---- Copy to DisFuse Builder ----------------------------------------- */

  /** What the copy is made from: every workspace, with the open one as it is on screen. */
  const builderCopySource = useCallback(
    () => ({
      project: session.project,
      activeVersion: activeVersion.current,
      workspace: editor.workspaceRef.current,
      currentWorkspaceId: currentWorkspace.current?._id,
      /* So blocks from Workshop packs become the packs' own steps. */
      packs: blockPacksRef.current,
    }),
    [editor, session.project],
  );

  const openBuilderCopy = useCallback(
    async (copy) => {
      await flushSaves();
      window.location.href = `/@${user.username}/${copy._id}/workspace`;
    },
    [flushSaves, user],
  );

  /* ---- Templates ------------------------------------------------------ */

  /**
   * Teaches the editor the blocks of packs installed while it was open —
   * by importing a template that needs them — and puts them in the
   * toolbox without re-injecting the workspace.
   */
  const addBlockPacks = useCallback(
    (packs) => {
      if (!packs?.length) return;

      registerBlockPacks(packs);

      const added = new Set(packs.map((pack) => String(pack._id)));
      const all = [
        ...blockPacksRef.current.filter((pack) => !added.has(String(pack._id))),
        ...packs,
      ];

      blockPacksRef.current = all;
      setBlockPacks(all);

      editor.workspaceRef.current?.updateToolbox(getToolbox(all, user));
    },
    [editor, user],
  );

  /** An empty workspace for a template to go in, opened. Owner only. */
  const openNewWorkspace = useCallback(
    async (name) => {
      await flushSaves();

      if (activeVersion.current) {
        const result = await createVersionWorkspace(
          projectId,
          activeVersion.current._id,
          { name },
        );

        versions.actions.applyVersionResult(result);

        const list = result.version?.workspaces ?? [];
        await openWorkspace(list, { index: list.length - 1 });
        return;
      }

      const updated = await api
        .post(`/projects/${projectId}/workspaces`, { name })
        .then(data);

      session.setProject((current) => ({
        ...current,
        workspaces: updated.workspaces,
      }));

      await openWorkspace(updated.workspaces, {
        index: updated.workspaces.length - 1,
      });
    },
    [flushSaves, openWorkspace, projectId, session, versions.actions],
  );

  const runTemplateImport = useCallback(
    (templateId) =>
      importTemplate({
        templateId,
        getWorkspace: () => editor.workspaceRef.current,
        project: session.project,
        currentWorkspaceId: currentWorkspace.current?._id,
        user,
        canCreateWorkspaces: isOwner,
        loadedPacks: blockPacksRef.current,
        onPacksLoaded: addBlockPacks,
        openNewWorkspace,
        modalColors,
      }),
    [
      addBlockPacks,
      editor,
      isOwner,
      modalColors,
      openNewWorkspace,
      session.project,
      user,
    ],
  );

  /**
   * "Save as Template" and "Save Workspace as Template".
   *
   * Only blocks anybody could load can go in a template, so BlockBuddy
   * blocks and blocks from private packs are turned away here, with the
   * reason, rather than at Publish.
   */
  function saveAsTemplate(blocks, workspace, suggestedName = "") {
    const data = serializeBlocksAsTemplate(blocks, workspace);

    const privatePacks = new Set(
      blockPacksRef.current
        .filter((pack) => pack.private)
        .map((pack) => String(pack._id)),
    );

    const problem = describeBlockedTypes(
      checkTemplateTypes(blockTypesIn(JSON.parse(data).blocks.blocks), {
        privatePacks,
      }),
    );

    if (problem)
      return Swal.fire({
        ...modalColors,
        title: "These blocks can't go in a template",
        text: problem,
        icon: "warning",
      });

    createTemplateFlow({
      openIn: "new-tab",
      draft: data,
      initialName: suggestedName,
      intro:
        "A copy of these blocks will go into a new template. The template and this project are separate, so changing one won't change the other.",
      modalColors,
    });
  }

  /* A template chosen somewhere else — "Use in a project" on its page —
     arrives as `?template=` and is imported once the blocks are on
     screen. The parameter is dropped first, so a reload doesn't import
     it twice. */
  useEffect(() => {
    if (!editor.ready || phase !== "editing") return;

    const pending = searchParams.get("template");
    if (!pending) return;

    setSearchParams(
      (params) => {
        params.delete("template");
        return params;
      },
      { replace: true },
    );

    runTemplateImport(pending);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor.ready, phase]);

  /* ---- Render ---------------------------------------------------------- */

  const loading = phase === "loading" || phase === "preparing" || !editor.ready;

  return (
    <>
      <Helmet>
        <title>{`${project?.name || "Workspace"} | DisFuse`}</title>
      </Helmet>

      <WorkspaceBar
        project={project ?? {}}
        workspace={editor.workspaceRef.current}
        activeUsers={session.activeUsers}
        currentWorkspace={currentWorkspace.current}
        versions={versions.versions}
        activeVersion={versions.versions.find(
          (version) => String(version._id) === String(versions.activeVersionId),
        )}
        blockCount={blockCount}
        saveState={saveState}
        savedAt={savedAt}
        canManage={isOwner}
        reconnecting={session.status === "reconnecting"}
        onOpenSecrets={() => setSecretsOpen(true)}
        onOpenInvite={() => setInviteOpen(true)}
        onToggleToolbox={() => toggleToolbox(editor.workspaceRef.current)}
        onShowCode={handleShowCode}
        onExport={handleExport}
        onOpenTemplates={() => setTemplatesOpen(true)}
        onCopyToBuilder={() => setBuilderCopyOpen(true)}
      />

      <CodeView />

      <MessagePreview
        workspaceRef={editor.workspaceRef}
        project={project ?? {}}
      />

      <ModalPreview workspaceRef={editor.workspaceRef} project={project ?? {}} />

      <SecretsModal
        open={secretsOpen}
        project={project ?? {}}
        canManage={isOwner}
        modalColors={modalColors}
        onClose={() => setSecretsOpen(false)}
        onSave={(updated) =>
          session.setProject((current) => ({
            ...current,
            secrets: updated.secrets,
          }))
        }
      />

      <InviteModal
        open={inviteOpen}
        project={project ?? {}}
        modalColors={modalColors}
        onClose={() => setInviteOpen(false)}
        onSave={(updated) =>
          session.setProject((current) => ({
            ...current,
            collaborators: updated.collaborators,
          }))
        }
      />

      <TemplatesModal
        open={templatesOpen}
        viewer={user}
        onClose={() => setTemplatesOpen(false)}
        onImport={(templateId) => {
          /* SweetAlert asks where the blocks go, and it can't show above
             a <dialog> — so this one steps aside first. */
          setTemplatesOpen(false);
          runTemplateImport(templateId);
        }}
        onCreate={() => {
          setTemplatesOpen(false);
          createTemplateFlow({ openIn: "new-tab", modalColors });
        }}
      />

      <BuilderCopyModal
        open={builderCopyOpen}
        project={project ?? {}}
        isOwner={isOwner}
        getSource={builderCopySource}
        onOpenCopy={openBuilderCopy}
        onClose={() => setBuilderCopyOpen(false)}
      />

      <SaveImageModal
        target={imageTarget}
        onClose={() => setImageTarget(null)}
      />

      <VersionControl
        versions={versions.versions}
        activeVersionId={versions.activeVersionId}
        canManage={versions.state.canManage}
        premium={versions.state.premium}
        maxVersions={versions.state.maxVersions}
        premiumMaxVersions={versions.state.premiumMaxVersions}
        busy={versions.busy}
        modalColors={modalColors}
        onSwitch={versions.actions.switchTo}
        onCreate={versions.actions.create}
        onRename={versions.actions.rename}
        onDelete={versions.actions.remove}
      />

      <div className="load-container">{loading ? <LoadingAnim /> : ""}</div>

      {/* Where code generation and export build throwaway workspaces. */}
      <div className="invisibleWs" />

      <div className="workspace-container">
        <div className="right">
          <WorkspaceTabs
            currentTab={currentWorkspace.current}
            onClick={loadTab}
            project={project ?? {}}
            setProject={session.setProject}
            workspace={editor.workspaceRef.current}
            modalColors={modalColors}
            editable={isOwner}
            activeVersionId={versions.activeVersionId}
            onVersionUpdate={versions.actions.applyVersionResult}
            onWorkspaceRemoved={(removedId, updated) => {
              /* Only reopen when the tab that went was the one on screen;
                 deleting a different tab shouldn't move the user. */
              if (String(removedId) !== String(currentWorkspace.current?._id))
                return;

              openWorkspace(updated.workspaces);
            }}
          />
          <div id="workspace" />
        </div>
      </div>
    </>
  );
}
