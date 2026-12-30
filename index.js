const {
  Client,
  GatewayIntentBits,
  AuditLogEvent,
  PermissionsBitField,
  EmbedBuilder
} = require("discord.js");

const token = process.env.DISCORD_TOKEN;

// الإعدادات الأساسية
const LOG_CHANNEL_ID = "1587702413178052670";
const RULES_CHANNEL_ID = "1577064308485922916";
const EXEMPT_ROLE_IDS = new Set(["1587423860121411737"]);
const DEV_IDS = new Set([
  // "123456789012345678"
]);

const MAX_CHANNEL_DELETES = 5;
const WINDOW_MS = 60 * 1000;
const channelDeleteTracker = new Map();

const RULES_PART_1 = [
  "# 🛡️・قوانين سيرفر OB",
  "## يرجى قراءة القوانين والالتزام بها:",
  "## 1・ الاحترام",
  "- احترام جميع الأعضاء والإدارة.",
  "- يمنع السب والشتم والإهانة.",
  "- يمنع الاستفزاز والمشاكل بين الأعضاء.",
  "## 2・ الشات",
  "- يمنع السبام وتكرار الرسائل.",
  "- يمنع نشر الروابط والإعلانات بدون إذن.",
  "- يمنع إرسال محتوى غير لائق.",
  "## 3・ الرومات الصوتية",
  "- يمنع الإزعاج والصراخ.",
  "- يمنع تشغيل الأغاني أو الأصوات المزعجة بدون إذن.",
  "- احترام الموجودين في الروم."
].join("\n");

const RULES_PART_2 = [
  "## 4・ قوانين فورتنايت",
  "- يمنع الغش أو استخدام الهاكات.",
  "- يمنع التخريب على أعضاء التيم.",
  "- يمنع انتحال أسماء أعضاء التيم.",
  "- اللعب بروح رياضية واحترام الجميع.",
  "## 5・ الإدارة",
  "- يمنع انتحال شخصية الإداريين.",
  "- يمنع مخالفة قرارات الإدارة.",
  "- يمنع طلب الرتب بشكل متكرر.",
  "- أي مشكلة يتم رفعها للإدارة.",
  "## 6・ العقوبات",
  "- المخالفة الأولى: تحذير.",
  "- المخالفة الثانية: ميوت.",
  "- المخالفة الثالثة: طرد أو باند حسب المخالفة.",
  "━━━━━━━━━━━━━━━━━━",
  "## OB TEAM ・ الاحترام أساس التيم",
  "دخولك للسيرفر يعني موافقتك على جميع القوانين. 🖤"
].join("\n");

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildInvites,
    GatewayIntentBits.GuildWebhooks
  ]
});

async function sendLog(guild, embed) {
  if (!guild || !LOG_CHANNEL_ID) return;
  try {
    const channel =
      guild.channels.cache.get(LOG_CHANNEL_ID) ||
      (await guild.channels.fetch(LOG_CHANNEL_ID).catch(() => null));
    if (!channel || !channel.isTextBased()) return;
    await channel.send({ embeds: [embed] }).catch(() => {});
  } catch (err) {
    console.error("Log send error:", err);
  }
}

function makeEmbed(title, color, fields = [], description = null) {
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setColor(color)
    .setTimestamp();
  if (description) embed.setDescription(description.slice(0, 4000));
  if (fields.length) embed.addFields(fields.slice(0, 25));
  return embed;
}

async function isExempt(guild, userId) {
  if (!userId) return false;
  if (userId === guild.ownerId) return true;
  if (DEV_IDS.has(userId)) return true;

  try {
    const member = await guild.members.fetch(userId);
    if (member.roles.cache.some((role) => EXEMPT_ROLE_IDS.has(role.id))) {
      return true;
    }
  } catch {
    // تجاهل إذا العضو غير متاح
  }

  return false;
}

async function hasAdmin(guild, userId) {
  try {
    const member = await guild.members.fetch(userId);
    return member.permissions.has(PermissionsBitField.Flags.Administrator);
  } catch {
    return false;
  }
}

async function punishUser(guild, userId, reason) {
  try {
    const member = await guild.members.fetch(userId);
    if (!member.moderatable && !member.bannable) return;

    const removableRoles = member.roles.cache.filter(
      (r) => r.id !== guild.id && r.editable
    );
    const removedNames = removableRoles.map((r) => r.name);
    if (removableRoles.size > 0) {
      await member.roles.remove(removableRoles, reason).catch(() => {});
    }

    let banned = false;
    if (member.bannable) {
      await member.ban({ reason }).catch(() => {});
      banned = true;
    }

    await sendLog(
      guild,
      makeEmbed("🚨 تنفيذ عقوبة Anti-Nuke", 0xed4245, [
        { name: "المعاقب", value: `<@${userId}> (\`${userId}\`)`, inline: false },
        { name: "السبب", value: reason, inline: false },
        {
          name: "الرتب المسحوبة",
          value: removedNames.length ? removedNames.join(", ") : "لا يوجد",
          inline: false
        },
        { name: "تم التبنيد", value: banned ? "نعم" : "لا", inline: true }
      ])
    );
  } catch (err) {
    console.error("Punish error:", err);
  }
}

function recordChannelDelete(guildId, userId) {
  const key = `${guildId}:${userId}`;
  const now = Date.now();
  const list = (channelDeleteTracker.get(key) || []).filter((t) => now - t < WINDOW_MS);
  list.push(now);
  channelDeleteTracker.set(key, list);
  return list.length;
}

async function getAuditEntry(guild, type, targetId = null) {
  try {
    const logs = await guild.fetchAuditLogs({ type, limit: 5 });
    const now = Date.now();
    return (
      logs.entries.find((e) => {
        const recent = now - e.createdTimestamp < 12_000;
        if (!recent) return false;
        if (!targetId) return true;
        return e.target?.id === targetId;
      }) || null
    );
  } catch {
    return null;
  }
}

async function postRules(guild) {
  const channel =
    guild.channels.cache.get(RULES_CHANNEL_ID) ||
    (await guild.channels.fetch(RULES_CHANNEL_ID).catch(() => null));
  if (!channel || !channel.isTextBased()) return false;

  const embed1 = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setDescription(RULES_PART_1);

  const embed2 = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setDescription(RULES_PART_2)
    .setTimestamp();

  await channel.send({
    content: "@everyone",
    embeds: [embed1, embed2],
    allowedMentions: { parse: ["everyone"] }
  });
  return true;
}

client.once("clientReady", async () => {
  console.log(`Logged in as ${client.user.tag} — Anti-Nuke + Full Logs + Rules Active`);
  for (const guild of client.guilds.cache.values()) {
    await sendLog(
      guild,
      makeEmbed("✅ تشغيل البوت واللوقات", 0x57f287, [
        { name: "البوت", value: `${client.user.tag}`, inline: true },
        { name: "روم اللوقات", value: `<#${LOG_CHANNEL_ID}>`, inline: true }
      ])
    );
  }
});

// أمر إرسال القوانين للأونر أو الأدمن
client.on("messageCreate", async (message) => {
  if (message.author.bot || !message.guild) return;
  if (message.content !== "!sendrules") return;

  const isAdmin = message.member?.permissions.has(PermissionsBitField.Flags.Administrator);
  if (!isAdmin && message.author.id !== message.guild.ownerId) return;

  const ok = await postRules(message.guild).catch(() => false);
  await message.react(ok ? "✅" : "❌").catch(() => {});
});

// 1) دخول عضو أو بوت + منع إضافة البوتات
client.on("guildMemberAdd", async (member) => {
  const guild = member.guild;
  const entry = member.user.bot
    ? await getAuditEntry(guild, AuditLogEvent.BotAdd, member.id)
    : null;
  const executor = entry?.executor || null;

  await sendLog(
    guild,
    makeEmbed(
      member.user.bot ? "🤖 دخول بوت" : "📥 دخول عضو",
      member.user.bot ? 0xfee75c : 0x57f287,
      [
        { name: "العضو", value: `<@${member.id}> (\`${member.id}\`)`, inline: false },
        {
          name: "أضافه (Audit Log)",
          value: executor ? `<@${executor.id}> (\`${executor.id}\`)` : "غير معروف",
          inline: false
        }
      ]
    )
  );

  if (!member.user.bot) return;
  if (await isExempt(guild, executor?.id)) return;

  await member.kick("Anti-BotAdd: unauthorized bot added").catch(() => {});
  if (executor?.id) {
    await punishUser(guild, executor.id, "Anti-BotAdd: tried to add a bot");
  }
});

// 2) خروج أو طرد عضو
client.on("guildMemberRemove", async (member) => {
  const guild = member.guild;
  const entry = await getAuditEntry(guild, AuditLogEvent.MemberKick, member.id);
  const executor = entry?.executor || null;

  await sendLog(
    guild,
    makeEmbed(
      executor ? "👢 طرد عضو" : "📤 خروج عضو",
      executor ? 0xed4245 : 0x99aab5,
      [
        { name: "العضو", value: `${member.user.tag} (\`${member.id}\`)`, inline: false },
        {
          name: "المنفذ",
          value: executor ? `<@${executor.id}> (\`${executor.id}\`)` : "خروج ذاتي / غير مسجل",
          inline: false
        },
        { name: "السبب", value: entry?.reason || "لا يوجد", inline: false }
      ]
    )
  );

  if (!executor?.id || (await isExempt(guild, executor.id))) return;
  await punishUser(guild, executor.id, "Anti-Nuke: unauthorized kick attempt");
});

// 3) تعديل رتب عضو (سحب / إضافة) + Timeout
client.on("guildMemberUpdate", async (oldMember, newMember) => {
  const guild = newMember.guild;

  const addedRoles = newMember.roles.cache.filter((r) => !oldMember.roles.cache.has(r.id));
  const removedRoles = oldMember.roles.cache.filter((r) => !newMember.roles.cache.has(r.id));

  if (addedRoles.size > 0 || removedRoles.size > 0) {
    const entry = await getAuditEntry(guild, AuditLogEvent.MemberRoleUpdate, newMember.id);
    const executor = entry?.executor;

    const fields = [
      { name: "العضو", value: `<@${newMember.id}> (\`${newMember.id}\`)`, inline: false },
      {
        name: "المنفذ",
        value: executor ? `<@${executor.id}> (\`${executor.id}\`)` : "غير معروف",
        inline: false
      }
    ];
    if (addedRoles.size > 0) {
      fields.push({
        name: "➕ رتب مضافة",
        value: addedRoles.map((r) => `${r.name} (\`${r.id}\`)`).join(", "),
        inline: false
      });
    }
    if (removedRoles.size > 0) {
      fields.push({
        name: "➖ رتب مسحوبة",
        value: removedRoles.map((r) => `${r.name} (\`${r.id}\`)`).join(", "),
        inline: false
      });
    }

    await sendLog(guild, makeEmbed("🛡️ تحديث رتب عضو", 0x5865f2, fields));
  }

  if (oldMember.communicationDisabledUntilTimestamp !== newMember.communicationDisabledUntilTimestamp) {
    const entry = await getAuditEntry(guild, AuditLogEvent.MemberUpdate, newMember.id);
    const executor = entry?.executor;
    await sendLog(
      guild,
      makeEmbed("⏳ تحديث Timeout", 0xfee75c, [
        { name: "العضو", value: `<@${newMember.id}> (\`${newMember.id}\`)`, inline: false },
        {
          name: "المنفذ",
          value: executor ? `<@${executor.id}> (\`${executor.id}\`)` : "غير معروف",
          inline: false
        },
        {
          name: "إلى وقت",
          value: newMember.communicationDisabledUntil
            ? newMember.communicationDisabledUntil.toISOString()
            : "تمت الإزالة",
          inline: false
        }
      ])
    );
  }
});

// 4) البان وفك البان
client.on("guildBanAdd", async (ban) => {
  const guild = ban.guild;
  const entry = await getAuditEntry(guild, AuditLogEvent.MemberBanAdd, ban.user.id);
  const executor = entry?.executor || null;

  await sendLog(
    guild,
    makeEmbed("🔨 تبنيد عضو", 0xed4245, [
      { name: "المبند", value: `${ban.user.tag} (\`${ban.user.id}\`)`, inline: false },
      {
        name: "المنفذ",
        value: executor ? `<@${executor.id}> (\`${executor.id}\`)` : "غير معروف",
        inline: false
      },
      { name: "السبب", value: ban.reason || entry?.reason || "لا يوجد", inline: false }
    ])
  );

  if (!executor?.id || (await isExempt(guild, executor.id))) return;

  await guild.members.unban(ban.user.id, "Anti-Nuke: revert unauthorized ban").catch(() => {});
  await punishUser(guild, executor.id, "Anti-Nuke: unauthorized ban attempt");
});

client.on("guildBanRemove", async (ban) => {
  const guild = ban.guild;
  const entry = await getAuditEntry(guild, AuditLogEvent.MemberBanRemove, ban.user.id);
  const executor = entry?.executor || null;

  await sendLog(
    guild,
    makeEmbed("🔓 فك بان", 0x57f287, [
      { name: "العضو", value: `${ban.user.tag} (\`${ban.user.id}\`)`, inline: false },
      {
        name: "المنفذ",
        value: executor ? `<@${executor.id}> (\`${executor.id}\`)` : "غير معروف",
        inline: false
      }
    ])
  );
});

// 5) الرومات (إنشاء / حذف / تعديل)
client.on("channelCreate", async (channel) => {
  if (!channel.guild) return;
  const entry = await getAuditEntry(channel.guild, AuditLogEvent.ChannelCreate, channel.id);
  const executor = entry?.executor;
  await sendLog(
    channel.guild,
    makeEmbed("📁 إنشاء روم", 0x57f287, [
      { name: "الروم", value: `${channel.name} (\`${channel.id}\`)`, inline: false },
      {
        name: "المنفذ",
        value: executor ? `<@${executor.id}> (\`${executor.id}\`)` : "غير معروف",
        inline: false
      }
    ])
  );
});

client.on("channelDelete", async (channel) => {
  const guild = channel.guild;
  if (!guild) return;

  const entry = await getAuditEntry(guild, AuditLogEvent.ChannelDelete, channel.id);
  const executor = entry?.executor || null;
  const executorId = executor?.id;
  const count = executorId ? recordChannelDelete(guild.id, executorId) : 0;

  await sendLog(
    guild,
    makeEmbed("🗑️ حذف روم", 0xed4245, [
      { name: "الروم", value: `${channel.name} (\`${channel.id}\`)`, inline: false },
      {
        name: "المنفذ",
        value: executor ? `<@${executor.id}> (\`${executor.id}\`)` : "غير معروف",
        inline: false
      },
      { name: "عدد الحذف (60ث)", value: `${count} / ${MAX_CHANNEL_DELETES}`, inline: true }
    ])
  );

  if (!executorId || (await isExempt(guild, executorId))) return;

  const admin = await hasAdmin(guild, executorId);
  if (count > MAX_CHANNEL_DELETES) {
    await punishUser(
      guild,
      executorId,
      admin
        ? `Anti-Nuke: deleted ${count} channels (limit ${MAX_CHANNEL_DELETES})`
        : "Anti-Nuke: unauthorized channel deletion"
    );
  }
});

client.on("channelUpdate", async (oldChannel, newChannel) => {
  if (!newChannel.guild) return;
  const entry = await getAuditEntry(newChannel.guild, AuditLogEvent.ChannelUpdate, newChannel.id);
  const executor = entry?.executor;
  const changes = [];
  if (oldChannel.name !== newChannel.name) {
    changes.push(`الاسم: \`${oldChannel.name}\` ← \`${newChannel.name}\``);
  }
  if (!changes.length) return;

  await sendLog(
    newChannel.guild,
    makeEmbed("✏️ تعديل روم", 0xfee75c, [
      { name: "الروم", value: `<#${newChannel.id}> (\`${newChannel.id}\`)`, inline: false },
      {
        name: "المنفذ",
        value: executor ? `<@${executor.id}> (\`${executor.id}\`)` : "غير معروف",
        inline: false
      },
      { name: "التغييرات", value: changes.join("\n"), inline: false }
    ])
  );
});

// 6) الرسائل (حذف / تعديل)
client.on("messageDelete", async (message) => {
  if (!message.guild || message.channelId === LOG_CHANNEL_ID) return;
  const entry = await getAuditEntry(message.guild, AuditLogEvent.MessageDelete, message.author?.id);
  const executor = entry?.executor;

  await sendLog(
    message.guild,
    makeEmbed(
      "🧾 حذف رسالة",
      0xed4245,
      [
        {
          name: "صاحب الرسالة",
          value: message.author ? `<@${message.author.id}> (\`${message.author.id}\`)` : "غير معروف",
          inline: false
        },
        { name: "الروم", value: `<#${message.channelId}>`, inline: true },
        {
          name: "الحاذف (Audit Log)",
          value: executor ? `<@${executor.id}>` : "صاحبها / غير مسجل",
          inline: true
        }
      ],
      message.content || "*محتوى غير متوفر بالكاش*"
    )
  );
});

client.on("messageUpdate", async (oldMessage, newMessage) => {
  if (!newMessage.guild || newMessage.channelId === LOG_CHANNEL_ID) return;
  if (oldMessage.content === newMessage.content) return;

  await sendLog(
    newMessage.guild,
    makeEmbed("📝 تعديل رسالة", 0x5865f2, [
      {
        name: "العضو",
        value: newMessage.author ? `<@${newMessage.author.id}>` : "غير معروف",
        inline: false
      },
      { name: "الروم", value: `<#${newMessage.channelId}>`, inline: true },
      { name: "قبل", value: (oldMessage.content || "*فارغ*").slice(0, 900), inline: false },
      { name: "بعد", value: (newMessage.content || "*فارغ*").slice(0, 900), inline: false }
    ])
  );
});

// 7) الفويس (دخول / خروج / انتقال / Mute / Deaf)
client.on("voiceStateUpdate", async (oldState, newState) => {
  const guild = newState.guild || oldState.guild;
  const member = newState.member || oldState.member;
  if (!guild || !member) return;

  let action = null;
  if (!oldState.channelId && newState.channelId) {
    action = `دخل روم <#${newState.channelId}>`;
  } else if (oldState.channelId && !newState.channelId) {
    action = `طلع من روم <#${oldState.channelId}>`;
  } else if (oldState.channelId !== newState.channelId) {
    action = `انتقل من <#${oldState.channelId}> إلى <#${newState.channelId}>`;
  } else if (oldState.serverMute !== newState.serverMute) {
    action = newState.serverMute ? "تم إعطاؤه Server Mute" : "تم فك Server Mute عنه";
  } else if (oldState.serverDeaf !== newState.serverDeaf) {
    action = newState.serverDeaf ? "تم إعطاؤه Server Deafen" : "تم فك Server Deafen عنه";
  }

  if (!action) return;

  await sendLog(
    guild,
    makeEmbed("🎙️ نشاط فويس", 0x9b59b6, [
      { name: "العضو", value: `<@${member.id}> (\`${member.id}\`)`, inline: false },
      { name: "الإجراء", value: action, inline: false }
    ])
  );
});

// 8) إنشاء / حذف الرتب
client.on("roleCreate", async (role) => {
  const entry = await getAuditEntry(role.guild, AuditLogEvent.RoleCreate, role.id);
  const executor = entry?.executor;
  await sendLog(
    role.guild,
    makeEmbed("🏷️ إنشاء رتبة", 0x57f287, [
      { name: "الرتبة", value: `${role.name} (\`${role.id}\`)`, inline: false },
      { name: "المنفذ", value: executor ? `<@${executor.id}>` : "غير معروف", inline: false }
    ])
  );
});

client.on("roleDelete", async (role) => {
  const entry = await getAuditEntry(role.guild, AuditLogEvent.RoleDelete, role.id);
  const executor = entry?.executor;
  await sendLog(
    role.guild,
    makeEmbed("🏷️ حذف رتبة", 0xed4245, [
      { name: "الرتبة", value: `${role.name} (\`${role.id}\`)`, inline: false },
      { name: "المنفذ", value: executor ? `<@${executor.id}>` : "غير معروف", inline: false }
    ])
  );
});

// 9) الدعوات والـ Webhooks
client.on("inviteCreate", async (invite) => {
  if (!invite.guild) return;
  await sendLog(
    invite.guild,
    makeEmbed("🔗 إنشاء دعوة", 0x5865f2, [
      { name: "الكود", value: `\`${invite.code}\``, inline: true },
      { name: "المنشئ", value: invite.inviter ? `<@${invite.inviter.id}>` : "غير معروف", inline: true }
    ])
  );
});

client.on("webhooksUpdate", async (channel) => {
  if (!channel.guild) return;
  const entry = await getAuditEntry(channel.guild, AuditLogEvent.WebhookCreate, channel.id);
  const executor = entry?.executor;
  await sendLog(
    channel.guild,
    makeEmbed("🪝 تحديث Webhooks", 0xfee75c, [
      { name: "الروم", value: `<#${channel.id}>`, inline: true },
      { name: "المنفذ", value: executor ? `<@${executor.id}>` : "غير معروف", inline: true }
    ])
  );
});

client.login(token).catch((err) => {
  console.error("Login failed:", err);
});
