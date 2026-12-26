const { _electron } = require("playwright");
const { selectOption } = require("./select-menu.cjs");
const assert = require("node:assert/strict");
const {
  mkdtemp,
  mkdir,
  copyFile,
  writeFile,
  stat,
  rm,
} = require("node:fs/promises");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");
const { spawnSync } = require("node:child_process");
const project = resolve(__dirname, "..");
const screenshots =
  process.env.VEXA_TEST_SCREENSHOTS || join(project, "test-results", "capacity");
const results = { checks: [], errors: [], performance: null };
let root, app, page;
function check(name, value) {
  assert.ok(value, name);
  results.checks.push(name);
  console.log("PASS", name);
}
async function until(fn, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Wall capacity state timed out");
}
const button = (name) => page.getByRole("button", { name, exact: true });
const filename = (number) => `${String(number).padStart(2, "0")}-sample.mp4`;
const card = (number) =>
  page.getByRole("checkbox", { name: filename(number), exact: true });
const selectedNames = () =>
  page.locator(".selection-item .filename").allTextContents();
async function selected(count) {
  await page.waitForFunction(
    (count) => document.querySelector(".selection-bar strong")?.textContent === String(count),
    count,
  );
}
async function openLibrary() {
  await page.locator(".main-nav").getByRole("button", { name: /视频库/ }).click();
  await card(1).waitFor();
  await until(() => button("全选当前列表").isEnabled());
}
async function take(name) {
  await page.mouse.move(2, 2);
  await page.screenshot({ path: join(screenshots, name), animations: "disabled" });
}
async function count(value) {
  await page.locator(".subtle-button").click();
  await page
    .locator(".count-popover")
    .getByRole("button", { name: String(value), exact: true })
    .click();
  await until(() =>
    page
      .locator(".video-tile")
      .count()
      .then((amount) => amount === value),
  );
}
(async () => {
  root = await mkdtemp(join(tmpdir(), "vexa-capacity-desktop-"));
  const data = join(root, "data"),
    files = join(root, "videos");
  await mkdir(data);
  await mkdir(files);
  await writeFile(
    join(data, "settings.json"),
    JSON.stringify({ autoNext: false, randomStart: false, theme: "dark" }),
  );
  let fixture = join(
    project,
    "test-results/fixtures/测试视频 with spaces/01-alpine.mp4",
  );
  if (!(await stat(fixture).catch(() => null))) {
    fixture = join(root, "fixture.mp4");
    const encoded = spawnSync(
      require("ffmpeg-static"),
      [
        "-nostdin",
        "-v",
        "error",
        "-loop",
        "1",
        "-i",
        join(project, "ui-preview/assets/alpine.jpg"),
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=48000:cl=stereo",
        "-t",
        "25",
        "-vf",
        "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "30",
        "-pix_fmt",
        "yuv420p",
        "-r",
        "30",
        "-c:a",
        "aac",
        "-threads",
        "2",
        "-y",
        fixture,
      ],
      { windowsHide: true, timeout: 60000 },
    );
    assert.equal(encoded.status, 0, encoded.stderr?.toString());
  }
  for (let index = 0; index < 33; index++)
    await copyFile(
      fixture,
      join(files, filename(index + 1)),
    );
  app = await _electron.launch({
    executablePath: process.env.VEXA_TEST_EXECUTABLE || require("electron"),
    cwd: project,
    args: [
      ...(process.env.VEXA_TEST_EXECUTABLE ? [] : ["."]),
      `--user-data-dir=${data}`,
    ],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: undefined,
      VEXA_DATA_DIR: data,
    },
  });
  page = await app.firstWindow();
  page.on("pageerror", (error) => results.errors.push(error.message));
  await page.getByRole("heading", { name: "你的私人放映室." }).waitFor();
  await app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [files],
    });
  }, files);
  await page.getByRole("button", { name: "导入文件夹", exact: true }).click();
  await until(
    async () =>
      (
        await page.evaluate(() => window.vexa.queryLibrary({ limit: 100 }))
      ).items.filter((item) => item.status === "ready").length === 33,
    60000,
  );
  await button("关闭扫描状态").click();
  await page.locator('.virtual-media-grid[data-total="33"]').waitFor();
  await mkdir(screenshots, { recursive: true });
  await button("快捷选片").click();
  await button("顺序选择 9 个").waitFor();
  await take("library-quick-pick.png");
  await button("顺序选择 9 个").click();
  await selected(9);
  await button("查看已选").click();
  const choices = page.getByRole("dialog", { name: "已选视频", exact: true });
  await choices.waitFor();
  await take("library-selected.png");
  const ordered = Array.from({ length: 32 }, (_, i) => filename(i + 1));
  assert.deepEqual(await selectedNames(), ordered.slice(0, 9));
  check("ordered quick pick follows the current library order", true);
  await button(`设为首位 ${filename(2)}`).click();
  assert.deepEqual((await selectedNames()).slice(0, 3), [filename(2), filename(1), filename(3)]);
  await button(`从已选移除 ${filename(1)}`).click();
  await selected(8);
  assert.deepEqual(await selectedNames(), ordered.slice(1, 9));
  check(
    "promoting and removing choices also updates card order",
    (await card(2).locator(".media-check").textContent()).trim() === "1" &&
      (await card(1).getAttribute("aria-checked")) === "false",
  );
  await page.keyboard.press("Escape");
  await choices.waitFor({ state: "hidden" });
  check("Escape only closes the list and restores focus", await button("查看已选")
    .evaluate((el) => document.activeElement === el));
  await button("快捷选片").click();
  await button("随机选择 4 个").click();
  await selected(4);
  await button("查看已选").click();
  await choices.waitFor();
  const sampled = await selectedNames();
  const available = [...ordered, filename(33)];
  check(
    "random quick pick replaces the selection with four distinct library videos",
    new Set(sampled).size === 4 && sampled.every((name) => available.includes(name)),
  );
  await page.locator(".library-pills > span").click();
  await choices.waitFor({ state: "hidden" });
  await button("取消选择").click();

  await card(1).locator(".thumb").click();
  await selected(1);
  check("clicking the center of a thumbnail selects it without starting playback", (await page.locator(".video-tile").count()) === 0);
  await button("创建播放墙").click();
  const videos = page.locator(".video-tile video");
  await until(() => videos.evaluateAll((nodes) =>
    nodes.length === 1 && nodes[0].currentTime > 0 && !nodes[0].paused));
  const original = await videos.elementHandle();
  const before = await original.evaluate((video) => video.currentTime);
  await openLibrary();
  await card(1).locator(".on-wall").waitFor();
  await card(2).press("Space");
  await card(3).press("Space");
  await button("追加到播放墙").click();
  await until(() => videos.evaluateAll((nodes) =>
    nodes.length === 3 && nodes.every((v) => v.currentTime > 0 && !v.paused)));
  check(
    "appending two videos keeps the original player mounted and advancing",
    await original.evaluate((v, start) => v.isConnected && v.currentTime > start, before) &&
      await videos.evaluateAll((nodes) => new Set(nodes.map((v) => v.currentSrc)).size === 3),
  );
  await openLibrary();
  await button("快捷选片").click();
  await button("按空位随机选片").click();
  await selected(29);
  await button("查看已选").click();
  await choices.waitFor();
  const additions = await selectedNames();
  check(
    "picking for remaining slots excludes every existing player without interrupting playback",
    new Set(additions).size === 29 &&
      additions.every((name) => !ordered.slice(0, 3).includes(name)) &&
      await button("追加到播放墙").isEnabled() &&
      await original.evaluate((v) => v.isConnected && !v.paused),
  );
  await page.keyboard.press("Escape");
  await choices.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await page.locator(".selection-bar").waitFor({ state: "hidden" });
  await button("全选当前列表").click();
  await selected(32);
  await button("查看已选").click();
  await choices.waitFor();
  assert.deepEqual(await selectedNames(), ordered);
  check(
    "select all picks the first 32 of 33 and never partially appends an oversized batch",
    await button("追加到播放墙").isDisabled() &&
      (await button("追加到播放墙").textContent()).includes("29") &&
      (await videos.count()) === 3,
  );
  await page.keyboard.press("Escape");
  await choices.waitFor({ state: "hidden" });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await card(33).press("Space");
  await page.getByText(/最多选择 32 个视频/).waitFor();
  check(
    "attempting to manually select item 33 leaves all 32 original choices intact",
    (await card(33).getAttribute("aria-checked")) === "false" &&
      (await page.locator(".selection-bar strong").textContent()) === "32",
  );
  await card(32).press("Space");
  await selected(31);
  await card(33).press("Space");
  await selected(32);
  check(
    "deselecting a video frees its slot for a different video",
    (await card(32).getAttribute("aria-checked")) === "false" &&
      (await card(33).locator(".media-check").textContent()).trim() === "32",
  );
  await button("取消选择").click();
  await card(33).press("ControlOrMeta+a");
  await selected(32);
  check(
    "keyboard select all uses the same cap and original order from the last row",
    (await card(33).getAttribute("aria-checked")) === "false" &&
      (await card(32).getAttribute("aria-checked")) === "true",
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await button("创建播放墙").click();
  await until(async () => (await page.locator(".video-tile").count()) === 32);
  assert.deepEqual(await page.locator(".video-tile").evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("aria-label"))), ordered);
  check("the 32 selected files create independent players in selection order", true);
  const notice = page.locator(".performance-notice");
  await notice.waitFor();
  check(
    "many videos show a nonblocking resource hint",
    (await notice.textContent()).includes("资源") &&
      (await page.getByRole("dialog").count()) === 0,
  );
  const loadingStarted = Date.now();
  let loadingReported = false;
  await until(async () => {
    if (!loadingReported && Date.now() - loadingStarted > 5000) {
      loadingReported = true;
      console.log(
        "32-player loading state",
        await page.locator(".video-tile video").evaluateAll((videos) =>
          videos.reduce((counts, video) => {
            const key = `ready=${video.readyState},error=${video.error?.code || 0},size=${video.videoWidth}x${video.videoHeight}`;
            counts[key] = (counts[key] || 0) + 1;
            return counts;
          }, {}),
        ),
      );
    }
    return await page
      .locator(".video-tile video")
      .evaluateAll(
        (videos) =>
          videos.length === 32 &&
          videos.every(
            (video) =>
              video.readyState >= 2 &&
              video.videoWidth >= 1900 &&
              video.videoHeight === 1080,
          ),
      );
  }, 45000);
  await page.locator('[aria-label="全局百分比跳转"]').evaluate((input) => {
    input.value = "0";
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const baseline = await page
    .locator(".video-tile video")
    .evaluateAll((videos) =>
      videos.map((video) => video.getVideoPlaybackQuality().totalVideoFrames),
    );
  await page.waitForTimeout(4000);
  const stats = await page.locator(".video-tile video").evaluateAll((videos) =>
    videos.map((video) => ({
      time: video.currentTime,
      paused: video.paused,
      error: video.error?.code || null,
      frames: video.getVideoPlaybackQuality().totalVideoFrames,
      dropped: video.getVideoPlaybackQuality().droppedVideoFrames,
    })),
  );
  results.performance = {
    streams: 32,
    seconds: 4,
    syntheticLowComplexity: true,
    stats: stats.map((item, index) => ({
      ...item,
      advancedFrames: item.frames - baseline[index],
    })),
  };
  check(
    "32 actual 1080p players advance without decode errors",
    stats.every(
      (item, index) =>
        item.time > 1 &&
        !item.paused &&
        !item.error &&
        item.frames > baseline[index],
    ),
  );
  await page.screenshot({
    path: join(screenshots, "wall-32.png"),
    fullPage: true,
    animations: "disabled",
  });
  await notice.getByRole("button", { name: "开启省资源", exact: true }).click();
  await until(() =>
    page
      .locator(".video-tile video")
      .evaluateAll(
        (videos) =>
          !videos[0].paused && videos.slice(1).every((video) => video.paused),
      ),
  );
  check("resource hint action pauses all 31 non-main streams", true);
  await page.getByRole("button", { name: "恢复暂停画面", exact: true }).click();
  await until(() =>
    page
      .locator(".video-tile video")
      .evaluateAll((videos) => videos.every((video) => !video.paused)),
  );
  check("restoring resources resumes the previously playing streams", true);
  await count(24);
  await count(32);
  check(
    "count presets grow from 24 to 32 without duplicate media",
    await page
      .locator(".video-tile video")
      .evaluateAll(
        (videos) =>
          new Set(videos.map((video) => video.currentSrc)).size === 32,
      ),
  );
  await count(1);
  await until(() =>
    page
      .locator(".video-tile video")
      .first()
      .evaluate((video) => video.readyState >= 2),
  );
  const speed = page.getByRole("combobox", { name: "此画面倍速", exact: true });
  await page.getByRole("button", { name: "全部暂停", exact: true }).click();
  for (const value of [3, 5]) {
    await selectOption(speed, String(value));
    check(
      `single-player ${value}× reaches the actual player without resuming pause`,
      await page
        .locator(".video-tile video")
        .evaluate(
          (video, value) => video.playbackRate === value && video.paused,
          value,
        ),
    );
  }
  await page.getByRole("button", { name: "统一播放设置", exact: true }).click();
  for (const value of [3, 5]) {
    await page
      .getByRole("button", { name: `全部 ${value} 倍速`, exact: true })
      .click();
    check(
      `unified ${value}× reaches the actual player`,
      await page
        .locator(".video-tile video")
        .evaluate(
          (video, value) => video.playbackRate === value && video.paused,
          value,
        ),
    );
  }
  await page.getByRole("button", { name: "全部 1 倍速", exact: true }).click();
  await page
    .getByRole("button", { name: "收起统一播放设置", exact: true })
    .click();
  check("no renderer exceptions", results.errors.length === 0);
})()
  .catch(async (error) => {
    if (page) {
      results.failureState = await page
        .locator(".video-tile video")
        .evaluateAll((videos) =>
          videos.map((video) => ({
            ready: video.readyState,
            width: video.videoWidth,
            height: video.videoHeight,
            time: video.currentTime,
            paused: video.paused,
            error: video.error?.code || null,
          })),
        )
        .catch(() => []);
      console.log("Player failure state", JSON.stringify(results.failureState));
    }
    results.errors.push(error.message);
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await app?.close().catch(() => {});
    await mkdir(join(project, "test-results"), { recursive: true });
    await writeFile(
      join(project, "test-results/capacity-results.json"),
      JSON.stringify(results, null, 2),
    );
    if (root?.startsWith(join(tmpdir(), "vexa-capacity-desktop-")))
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 300,
      });
  });
