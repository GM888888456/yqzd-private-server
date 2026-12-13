"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

test("角色进度与会话在 Node 进程重启后恢复", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yqzd-state-"));
  const tokenFile = path.join(dataDir, "session.json");
  const stateModule = path.join(__dirname, "state.js");

  try {
    const first = spawnSync(process.execPath, ["-e", `
      const state = require(${JSON.stringify(stateModule)});
      state.accountManager.register("persist-test", "test-password");
      const created = state.createSession("persist-test");
      created.role.gold = 7654321;
      created.role.diamond = 12345;
      created.role.level = 9;
      created.role.addItem(20001, 17);
      created.role.clearedStages.add(10101);
      state.persistRole(created.role);
      require("node:fs").writeFileSync(${JSON.stringify(tokenFile)}, JSON.stringify({
        roleToken: created.roleToken, roleId: created.role.id
      }));
    `], { encoding: "utf8", env: { ...process.env, YQZD_DATA_DIR: dataDir } });
    assert.equal(first.status, 0, first.stderr || first.stdout);

    const second = spawnSync(process.execPath, ["-e", `
      const state = require(${JSON.stringify(stateModule)});
      const saved = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(tokenFile)}, "utf8"));
      const session = state.getSessionByToken(saved.roleToken);
      const role = state.getRoleById(saved.roleId);
      if (!session || !role) throw new Error("session or role was not restored");
      console.log(JSON.stringify({
        username: session.username, roleId: role.id, gold: role.gold,
        diamond: role.diamond, level: role.level,
        itemCount: role.getItemCount(20001), cleared: role.clearedStages.has(10101)
      }));
    `], { encoding: "utf8", env: { ...process.env, YQZD_DATA_DIR: dataDir } });
    assert.equal(second.status, 0, second.stderr || second.stdout);
    const restored = JSON.parse(second.stdout.trim());
    assert.deepEqual(restored, {
      username: "persist-test", roleId: 100001, gold: 7654321,
      diamond: 12345, level: 9, itemCount: 17, cleared: true
    });
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("损坏的角色快照会阻止静默重置", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yqzd-corrupt-"));
  const rolesFile = path.join(dataDir, "roles.json");
  const stateModule = path.join(__dirname, "state.js");
  const corrupt = "{not-json";
  try {
    fs.writeFileSync(rolesFile, corrupt);
    const child = spawnSync(process.execPath, ["-e", `require(${JSON.stringify(stateModule)})`], {
      encoding: "utf8", env: { ...process.env, YQZD_DATA_DIR: dataDir }
    });
    assert.notEqual(child.status, 0, "corrupt snapshot must fail closed");
    assert.match(child.stderr, /roles\.json/);
    assert.equal(fs.readFileSync(rolesFile, "utf8"), corrupt, "original snapshot must remain untouched");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
