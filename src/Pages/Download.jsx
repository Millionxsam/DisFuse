import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import "../styles/pages/download.css";

/* The desktop app is released from its own repository by electron-builder,
   which names every installer the same way:
   DisFuse-<version>-<platform>[-<arch>].<ext>. The page reads the latest
   release straight from GitHub, so publishing a release is all it takes
   for the buttons here to point at it. */
const REPO = "millionxsam/disfuse-desktop";
const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;
/* The recent releases rather than /releases/latest: while a release is
   still uploading (or if an upload failed) the newest one has no
   installers yet, so the page uses the newest that does. */
const API_URL = `https://api.github.com/repos/${REPO}/releases?per_page=10`;
const INSTALLER = /\.(dmg|exe)$/;

const PLATFORMS = {
  windows: {
    name: "Windows",
    icon: "fa-brands fa-windows",
    downloads: [
      { label: "Windows x64", note: "Intel / AMD", match: /-win-x64\.exe$/ },
      { label: "Windows ARM", note: "Snapdragon", match: /-win-arm64\.exe$/ },
    ],
  },
  mac: {
    name: "macOS",
    icon: "fa-brands fa-apple",
    downloads: [
      { label: "macOS (Apple Silicon)", note: "M1 and newer", match: /-mac-arm64\.dmg$/ },
      { label: "macOS (Intel)", note: "Intel Macs", match: /-mac-x64\.dmg$/ },
    ],
  },
};

/* Apple Silicon can't be told apart from Intel by the user agent (Safari
   reports "Intel" on both), so Macs default to Apple Silicon (nearly
   every Mac sold since 2020) unless Chromium says otherwise. */
async function detect() {
  const ua = navigator.userAgent;
  const platform = navigator.userAgentData?.platform || navigator.platform || "";
  let os = null;
  if (/win/i.test(platform) || /Windows/.test(ua)) os = "windows";
  else if (/mac/i.test(platform) || /Mac OS X/.test(ua)) {
    // iPads also claim to be Macs; they can't run the app.
    os = navigator.maxTouchPoints > 1 ? null : "mac";
  }

  let arch = null;
  try {
    const hints = await navigator.userAgentData?.getHighEntropyValues?.([
      "architecture",
    ]);
    arch = hints?.architecture || null;
  } catch {
    /* not available */
  }
  return { os, arch };
}

function pickPrimary(os, arch) {
  if (os === "mac") return arch === "x86" ? "macOS (Intel)" : "macOS (Apple Silicon)";
  // Windows on ARM browsers report "arm"; everything else gets x64,
  // which also runs on ARM PCs through emulation.
  if (os === "windows") return arch === "arm" ? "Windows ARM" : "Windows x64";
  return null;
}

function formatSize(bytes) {
  return bytes ? `${Math.round(bytes / 1024 / 1024)} MB` : "";
}

export default function Download() {
  const [release, setRelease] = useState(null);
  const [failed, setFailed] = useState(false);
  const [env, setEnv] = useState({ os: null, arch: null });

  useEffect(() => {
    detect().then(setEnv);
    fetch(API_URL, { headers: { Accept: "application/vnd.github+json" } })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((releases) => {
        const usable = releases.find(
          (r) => !r.draft && !r.prerelease && r.assets?.some((a) => INSTALLER.test(a.name)),
        );
        if (!usable) throw new Error("no release with installers");
        setRelease(usable);
      })
      .catch(() => setFailed(true));
  }, []);

  const assets = release?.assets || [];
  const builds = Object.entries(PLATFORMS).flatMap(([os, p]) =>
    p.downloads
      .map((d) => {
        const asset = assets.find((a) => d.match.test(a.name));
        return asset && { ...d, os, icon: p.icon, url: asset.browser_download_url, size: asset.size };
      })
      .filter(Boolean),
  );

  const primaryLabel = pickPrimary(env.os, env.arch);
  const primary = builds.find((b) => b.label === primaryLabel);
  const others = builds.filter((b) => b !== primary);
  const version = release?.tag_name?.replace(/^v/, "");

  return (
    <div className="df-download">
      <Helmet>
        <title>Download DisFuse</title>
        <meta
          name="description"
          content="Download the DisFuse desktop app for Windows and macOS and host your Discord bots on your own computer."
        />
      </Helmet>

      <Link to="/" className="df-download-brand">
        <img src="/media/disfuse-clear.png" alt="" />
        <span>DisFuse</span>
      </Link>

      <main className="df-download-card">
        <img className="df-download-logo" src="/media/disfuse-clear.png" alt="" />
        <h1>DisFuse for desktop</h1>
        <p className="df-download-lead">
          Everything from the dashboard, faster, plus hosting your bots right on
          your own computer.
        </p>

        {!release && !failed && <div className="df-download-status">Finding the latest version…</div>}

        {failed && (
          <div className="df-download-status">
            Couldn't load the latest release.{" "}
            <a href={RELEASES_URL} target="_blank" rel="noopener noreferrer">
              Download it from GitHub
            </a>
            .
          </div>
        )}

        {release && (
          <>
            {primary ? (
              <a className="df-download-primary" href={primary.url}>
                <i className={primary.icon}></i>
                <span>
                  Download for {primary.label}
                  <small>
                    v{version} · {formatSize(primary.size)}
                  </small>
                </span>
              </a>
            ) : (
              <div className="df-download-status">
                The desktop app is available for Windows and macOS.
              </div>
            )}

            <div className="df-download-others">
              <h2>{primary ? "Other downloads" : `Downloads · v${version}`}</h2>
              <ul>
                {others.map((b) => (
                  <li key={b.label}>
                    <a href={b.url}>
                      <i className={b.icon}></i>
                      <span className="label">{b.label}</span>
                      <span className="note">{b.note}</span>
                      <span className="size">{formatSize(b.size)}</span>
                      <i className="fa-solid fa-download"></i>
                    </a>
                  </li>
                ))}
              </ul>
              <a className="df-download-all" href={RELEASES_URL} target="_blank" rel="noopener noreferrer">
                Release notes and all files <i className="fa-solid fa-arrow-up-right-from-square"></i>
              </a>
            </div>
          </>
        )}
      </main>

      <Link to="/projects" className="df-download-back">
        <i className="fa-solid fa-arrow-left"></i> Back to dashboard
      </Link>
    </div>
  );
}
