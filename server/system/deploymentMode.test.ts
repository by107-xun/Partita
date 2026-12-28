import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  _setDeploymentModeFilesForTest,
  getDeploymentModeView,
  isServerlessMode,
  resolveDeploymentTopology,
  saveDeploymentTopology,
} from "./deploymentMode";

test("deploymentMode defaults cleanly to local_only when no server relay is configured", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-deploy-mode-"));
  const modeFile = path.join(dir, "deployment-mode.json");
  const pkgFile = path.join(dir, "install-profile.json");
  const prevEnv = process.env.PARTITA_DEPLOY_MODE;
  delete process.env.PARTITA_DEPLOY_MODE;
  _setDeploymentModeFilesForTest({ modeFile, installProfile: pkgFile });
  try {
    assert.equal(resolveDeploymentTopology({ hasRelay: false }), "local_only");
    assert.equal(isServerlessMode({ hasRelay: false }), true);
    assert.equal(resolveDeploymentTopology({ hasRelay: true }), "with_server");

    fs.writeFileSync(pkgFile, JSON.stringify({ topology: "local_only" }), "utf8");
    assert.equal(resolveDeploymentTopology({ hasRelay: true }), "local_only");

    saveDeploymentTopology("with_server");
    assert.equal(resolveDeploymentTopology({ hasRelay: false }), "with_server");
    const view = getDeploymentModeView({ hasRelay: false });
    assert.equal(view.topology, "with_server");
    assert.match(view.summary, /中转服务器/);

    saveDeploymentTopology("local_only");
    const localView = getDeploymentModeView({ hasRelay: false });
    assert.equal(localView.topology, "local_only");
    assert.match(localView.label, /无服务器/);
  } finally {
    if (prevEnv !== undefined) process.env.PARTITA_DEPLOY_MODE = prevEnv;
    else delete process.env.PARTITA_DEPLOY_MODE;
    _setDeploymentModeFilesForTest({});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
