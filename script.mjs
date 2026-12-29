import fs from "node:fs/promises";
import "dotenv/config";

const checkApiHealth = async () => {
  console.log("🔍 Checking API status...");

  try {
    const res = await fetch("https://discord.com/api/v10/users/@me", {
      headers: { Authorization: `Bot ${process.env.DISCORD_TOKEN}` },
    });
    if (!res.ok) throw new Error(`HTTP status ${res.status}`);
  } catch (err) {
    console.error(
      `❌ [Error] Discord API is unreachable or token is invalid: ${err.message}`,
    );
    process.exit(1);
  }

  try {
    const res = await fetch("https://api.are.na/v3/me", {
      headers: { Authorization: `Bearer ${process.env.ARENA_TOKEN}` },
    });
    if (!res.ok) throw new Error(`HTTP status ${res.status}`);
  } catch (err) {
    console.error(
      `❌ [Error] Are.na API is unreachable or token is invalid: ${err.message}`,
    );
    process.exit(1);
  }

  console.log("✅ Both Discord and Are.na APIs are active.\n");
};

const snowflakeToKST = (snowflake) => {
  const DISCORD_EPOCH = 1420070400000n;
  const timestamp = (BigInt(snowflake) >> 22n) + DISCORD_EPOCH;

  return new Date(Number(timestamp)).toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
  });
};

const isValidSnowflake = (id) =>
  typeof id === "string" && /^\d{17,20}$/.test(id);

const createInitialState = async () => {
  console.log("🆕 state.json not found. Initializing from the first message...");

  const channelId = process.env.DISCORD_CHANNEL_ID;

  if (!channelId) {
    console.error(
      "❌ [Error] state.json not found and DISCORD_CHANNEL_ID is not set. Process terminated.",
    );
    process.exit(1);
  }

  let firstMessageId;

  try {
    const res = await fetch(
      `https://discord.com/api/v10/channels/${channelId}/messages?limit=1&after=0`,
      {
        headers: {
          Authorization: `Bot ${process.env.DISCORD_TOKEN}`,
        },
      },
    );

    if (!res.ok) {
      throw new Error(`HTTP status ${res.status} ${await res.text()}`);
    }

    const messages = await res.json();

    if (!Array.isArray(messages) || messages.length === 0) {
      throw new Error("Channel has no messages.");
    }

    firstMessageId = messages[0].id;

    if (!isValidSnowflake(firstMessageId)) {
      throw new Error(`Invalid message id: ${firstMessageId}`);
    }
  } catch (err) {
    console.error(
      `❌ [Error] Failed to initialize state from DISCORD_CHANNEL_ID (${channelId}): ${err.message}`,
    );
    process.exit(1);
  }

  const state = {
    time: null,
    messageId: firstMessageId,
    imageIndex: -1,
    userId: null,
    channelSlug: null,
    url: null,
  };

  await saveState(state);

  console.log(
    `💾 Initial state created: ${firstMessageId} | ${snowflakeToKST(firstMessageId)}\n`,
  );

  return state;
};

const loadState = async () => {
  try {
    await fs.access("./state.json");
  } catch {
    // state.json 이 없으면 종료하지 않고 초기화
    return createInitialState();
  }

  try {
    const rawData = await fs.readFile("./state.json", "utf8");
    const state = JSON.parse(rawData);

    if (state.messageId !== null && !isValidSnowflake(state.messageId)) {
      console.error(
        `❌ [Error] Invalid Discord messageId format in state.json: "${state.messageId}"`,
      );
      process.exit(1);
    }

    return state;
  } catch (err) {
    console.error(`❌ [Error] Failed to parse state.json: ${err.message}`);
    process.exit(1);
  }
};

const saveState = async (state) => {
  await fs.writeFile("./state.json", JSON.stringify(state, null, 2));
};

const getMembers = async (url) => {
  console.log("🔍 Checking CSV status...");

  try {
    const res = await fetch(url);

    if (!res.ok) {
      throw new Error(`HTTP Error: ${res.status} ${res.statusText}`);
    }

    const csv = await res.text();

    if (!csv.trim()) {
      throw new Error("CSV content is empty.");
    }

    const lines = csv.trim().split("\n");
    lines.shift();

    const members = new Map();

    for (const line of lines) {
      const [discordUserId, arenaSlug] = line.split(",");
      const id = discordUserId?.trim();
      const slug = arenaSlug?.trim();

      if (
        id &&
        slug &&
        slug.startsWith("birdcall-drawing-club/birdcalldrawingclub-")
      ) {
        members.set(id, slug);
      }
    }

    console.log(`✅ Successfully fetched CSV (${members.size} members).`);

    return members;
  } catch (err) {
    console.error(
      `❌ [Error] Failed to fetch or parse members CSV: ${err.message}`,
    );
    process.exit(1);
  }
};

const getChannels = async (group, token) => {
  const channels = new Map();
  const per = 100;
  let page = 1;

  while (true) {
    const res = await fetch(
      `https://api.are.na/v3/groups/${group}/contents?type=Channel&per=${per}&page=${page}&sort=created_at_asc`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    );

    if (!res.ok) {
      throw new Error(await res.text());
    }

    const { data } = await res.json();

    if (data.length === 0) {
      break;
    }

    for (const channel of data) {
      if (channel.slug.startsWith("birdcalldrawingclub-")) {
        channels.set(channel.slug, channel.id);
      }
    }

    page++;
  }

  return new Map(
    [...channels.entries()].sort(([slugA], [slugB]) =>
      slugA.localeCompare(slugB),
    ),
  );
};

const getRecentBlockKeys = async (channelId, token) => {
  const recentKeys = new Set();

  const res = await fetch(
    // get 24 blocks per channel
    `https://api.are.na/v3/channels/${channelId}/contents?per=24&page=1`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  );

  if (!res.ok) {
    console.error(
      `⚠️ [Are.na API Error] Failed to fetch channel (${channelId}): ${res.status}`,
    );
    return recentKeys;
  }

  const { data } = await res.json();

  for (const block of data || []) {
    const meta = block.metadata;
    if (
      meta?.discord_message_id !== undefined &&
      meta?.discord_image_index !== undefined
    ) {
      recentKeys.add(`${meta.discord_message_id}_${meta.discord_image_index}`);
    }
  }

  console.log(
    `🔎 [Are.na Loaded] Channel ID ${channelId}: Found ${recentKeys.size} valid metadata key(s) out of ${data?.length || 0} block(s).`,
  );

  return recentKeys;
};

const createBlock = async ({ url, id, token, metadata }) => {
  const body = {
    value: url,
    channels: [{ id }],
    metadata,
  };

  const res = await fetch("https://api.are.na/v3/blocks", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    throw new Error(await res.text());
  }

  return res.json();
};

const getMessages = async (id, token, state) => {
  const result = new Map();

  const fetchMessages = async (params) => {
    const url = new URL(`https://discord.com/api/v10/channels/${id}/messages`);

    url.searchParams.set("limit", "100");

    for (const [key, value] of Object.entries(params)) {
      if (value) {
        url.searchParams.set(key, value);
      }
    }

    const response = await fetch(url, {
      headers: {
        Authorization: `Bot ${token}`,
      },
    });

    if (!response.ok) {
      throw new Error(
        `Discord API Error: ${response.status} ${await response.text()}`,
      );
    }

    return response.json();
  };

  if (state.messageId) {
    const aroundMessages = await fetchMessages({ around: state.messageId });

    const stateMessage = aroundMessages.find(
      (message) => message.id === state.messageId,
    );

    if (!stateMessage) {
      console.warn(
        `⚠️ State message ${state.messageId} no longer exists in Discord (deleted?). Continuing with it as a cursor.`,
      );
    } else {
      for (const message of aroundMessages) {
        const images = (message.attachments ?? [])
          .filter((file) => file.content_type?.startsWith("image/"))
          .map((file) => ({ url: file.url }));

        if (images.length) {
          result.set(message.id, {
            messageId: message.id,
            userId: message.author.id,
            timestamp: snowflakeToKST(message.id),
            images,
          });
        }
      }
    }
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  let cursor = state.messageId;
  let pageNumber = 1;

  while (true) {
    const page = await fetchMessages({
      after: cursor,
    });

    let pageImageCount = 0;

    if (page.length === 0) {
      break;
    }

    page.reverse();

    for (const message of page) {
      const images = (message.attachments ?? [])
        .filter((file) => file.content_type?.startsWith("image/"))
        .map((file) => ({
          url: file.url,
        }));

      pageImageCount += images.length;

      if (images.length) {
        result.set(message.id, {
          messageId: message.id,
          userId: message.author.id,
          time: snowflakeToKST(message.id),
          images,
        });
      }
    }

    console.log(`\n===== PAGE (${pageNumber}) =====`);
    console.log(`after  : ${cursor} | ${snowflakeToKST(cursor)}`);
    console.log(`count  : ${page.length}`);
    console.log(`images : ${pageImageCount}`);
    console.log(`first  : ${page[0].id} | ${snowflakeToKST(page[0].id)}`);
    console.log(
      `last   : ${page[page.length - 1].id} | ${snowflakeToKST(
        page[page.length - 1].id,
      )}`,
    );

    if (page.length < 100) {
      console.log(`\n===== TOTAL PAGE (${pageNumber}) =====`);
      break;
    }

    cursor = page[page.length - 1].id;

    console.log(`\nnext cursor: ${cursor} | ${snowflakeToKST(cursor)}`);

    pageNumber++;

    await sleep(1000);
  }

  return [...result.values()].sort((a, b) => {
    const aa = BigInt(a.messageId);
    const bb = BigInt(b.messageId);

    if (aa < bb) return -1;
    if (aa > bb) return 1;

    return 0;
  });
};

const findChannelId = (channels, channelSlug) => {
  if (channels.has(channelSlug)) {
    return channels.get(channelSlug);
  }

  for (const [arenaSlug, channelId] of channels) {
    if (arenaSlug.startsWith(`${channelSlug}-`)) {
      return channelId;
    }
  }

  return null;
};

const getCSV = (url) => {
  const id = url.match(/\/d\/([\w-]+)/)?.[1];

  if (!id) {
    console.error("Invalid Google Sheets URL:", url);
    process.exit(1);
  }

  const gid = url.match(/[?#&]gid=(\d+)/)?.[1] ?? "0";

  return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`;
};

await checkApiHealth();

const state = await loadState();

const channels = await getChannels(
  process.env.ARENA_GROUP,
  process.env.ARENA_TOKEN,
);

const CSV_URL = getCSV(process.env.SHEET_URL);

const members = await getMembers(CSV_URL);

const IGNORED_USER_IDS = new Set([
  "1256531315461722123", // admin
]);

const messages = (
  await getMessages(
    process.env.DISCORD_CHANNEL_ID,
    process.env.DISCORD_TOKEN,
    state,
  )
).filter((message) => !IGNORED_USER_IDS.has(message.userId));

const unknownUsers = [];

for (const message of messages) {
  if (!members.has(message.userId)) {
    unknownUsers.push({
      userId: message.userId,
      messageId: message.messageId,
    });
  }
}

if (unknownUsers.length > 0) {
  console.error("\n❌ Unknown Discord users found:\n");

  for (const user of unknownUsers) {
    console.error(`- Discord user: ${user.userId}`);
    console.error(`  Message: ${user.messageId}`);
  }

  process.exit(1);
}

const tasks = [];
const missingChannels = [];

for (const message of messages) {
  const arenaSlug = members.get(message.userId);

  if (!arenaSlug) {
    console.error(`❌ Member not found: ${message.userId}`);

    continue;
  }

  const channelSlug = arenaSlug.split("/")[1];

  const channelId = findChannelId(channels, channelSlug);

  if (!channelId) {
    missingChannels.push({
      userId: message.userId,
      messageId: message.messageId,
      channelSlug,
    });

    continue;
  }

  for (const [imageIndex, image] of message.images.entries()) {
    const messageId = BigInt(message.messageId);
    const stateMessageId = state.messageId ? BigInt(state.messageId) : null;

    if (stateMessageId !== null && messageId < stateMessageId) {
      continue;
    }

    if (
      stateMessageId !== null &&
      messageId === stateMessageId &&
      imageIndex <= state.imageIndex
    ) {
      continue;
    }

    tasks.push({
      userId: message.userId,
      messageId: message.messageId,
      imageIndex,
      imageUrl: image.url,
      channelSlug,
      channelId,
    });
  }
}

if (missingChannels.length > 0) {
  console.error("\n❌ Arena channels not found:\n");

  for (const channel of missingChannels) {
    console.error(`- ${channel.channelSlug}`);
    console.error(`  Discord user: ${channel.userId}`);
    console.error(`  Message: ${channel.messageId}`);
  }

  process.exit(1);
}

if (tasks.length === 0) {
  console.log("✨ Everything is up to date.");
  process.exit(0);
}

console.log(`\nAll ${messages.length} messages matched`);
console.log(`${tasks.length} image(s)`);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DELAY = 1500;

let lastSuccessfulTask = null;

const channelKeysCache = new Map();

if (tasks.length > 0) {
  const first = tasks[0];
  const last = tasks[tasks.length - 1];

  console.log(`
===== TASK RANGE =====
FIRST:
${first.messageId} #${first.imageIndex + 1}
${snowflakeToKST(first.messageId)}
${first.imageUrl}
${first.channelSlug}

LAST:
${last.messageId} #${last.imageIndex + 1}
${snowflakeToKST(last.messageId)}
${last.imageUrl}
${last.channelSlug}`);
}

for (const [index, task] of tasks.entries()) {
  if (!channelKeysCache.has(task.channelId)) {
    const recentKeys = await getRecentBlockKeys(
      task.channelId,
      process.env.ARENA_TOKEN,
    );
    channelKeysCache.set(task.channelId, recentKeys);
  }

  const recentKeys = channelKeysCache.get(task.channelId);

  if (recentKeys.has(`${task.messageId}_${task.imageIndex}`)) {
    console.log(
      `⏭️ [${index + 1}/${tasks.length}] Duplicate skipped: ${task.channelSlug} image #${task.imageIndex + 1} (Msg: ${task.messageId})`,
    );
    continue;
  }

  console.log(
    `🆕 [${index + 1}/${tasks.length}] Starting upload: ${task.channelSlug} image #${task.imageIndex + 1} (${snowflakeToKST(task.messageId)})`,
  );

  try {
    await createBlock({
      url: task.imageUrl,
      id: task.channelId,
      token: process.env.ARENA_TOKEN,
      metadata: {
        discord_user_id: task.userId,
        discord_message_id: task.messageId,
        discord_image_index: task.imageIndex,
      },
    });

    console.log(
      `✅ [${index + 1}/${tasks.length}] ${task.channelSlug} image #${task.imageIndex + 1} ${snowflakeToKST(task.messageId)}`,
    );

    lastSuccessfulTask = task;
  } catch (err) {
    console.error(
      `❌ [${index + 1}/${tasks.length}] ${task.channelSlug} image #${task.imageIndex + 1} ${snowflakeToKST(task.messageId)}`,
    );

    console.error(err);

    if (lastSuccessfulTask) {
      await saveState({
        time: snowflakeToKST(lastSuccessfulTask.messageId),
        messageId: lastSuccessfulTask.messageId,
        imageIndex: lastSuccessfulTask.imageIndex,
        userId: lastSuccessfulTask.userId,
        channelSlug: lastSuccessfulTask.channelSlug,
        url: lastSuccessfulTask.imageUrl,
      });

      console.log(
        `💾 State saved: ${lastSuccessfulTask.messageId} / image #${lastSuccessfulTask.imageIndex + 1} ${snowflakeToKST(lastSuccessfulTask.messageId)}`,
      );
    } else {
      console.log(`💾 No successful uploads. State was not changed.`);
    }

    console.error("\n❌ Upload failed. Stopping.");
    process.exit(1);
  }

  await sleep(DELAY);
}

if (lastSuccessfulTask) {
  await saveState({
    time: snowflakeToKST(lastSuccessfulTask.messageId),
    messageId: lastSuccessfulTask.messageId,
    imageIndex: lastSuccessfulTask.imageIndex,
    userId: lastSuccessfulTask.userId,
    channelSlug: lastSuccessfulTask.channelSlug,
    url: lastSuccessfulTask.imageUrl,
  });

  console.log(
    `💾 State saved: ${lastSuccessfulTask.messageId} / image #${lastSuccessfulTask.imageIndex + 1}`,
  );
}

console.log(`\n🎉 Done! ${tasks.length} image(s) uploaded.`);
