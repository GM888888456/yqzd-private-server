"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { ConfigStore } = require("./config-loader");

test("config store loads and indexes nested v1016 sheets", () => {
  const store = new ConfigStore();
  assert.ok(store.raw && Object.keys(store.raw).length > 100, "raw tables loaded");

  // flat tables
  const item = store.getById("ItemCfg", 10003);
  assert.ok(item, "ItemCfg 10003 (铜钱) resolves");

  // nested sheet tables (v1016 StagePointCfg: stagePointCfgN/S/P/C)
  const stage = store.getById("StagePointCfg", 10101);
  assert.ok(stage, "StagePointCfg 10101 resolves through nested sheet");
  assert.equal(stage.id, 10101);
  assert.ok(typeof stage.stamina === "number");
  const stage2 = store.getById("StagePointCfg", 20101);
  assert.ok(stage2, "nested sheet S resolves (20101)");

  // double-sheet RewardCfg via getReward
  const sheet = (store.raw.RewardCfg || {}).rewardCfgNormal || {};
  const firstRewardId = Object.keys(sheet)[0];
  if (firstRewardId !== undefined) {
    const rw = store.getReward(Number(firstRewardId));
    assert.ok(rw !== undefined, `getReward(${firstRewardId}) resolves`);
  }

  // list dedupes
  const items = store.list("ItemCfg");
  assert.ok(items.length > 1000);
});
