require('dotenv').config();
const { Client, GatewayIntentBits, EmbedBuilder, SlashCommandBuilder, REST, Routes, PermissionFlagsBits, ChannelType, Events } = require('discord.js');
const fs = require('fs');
const path = require('path');

// ===== 상수 정의 =====
const TIME = {
    SECOND: 1000,
    MINUTE: 60 * 1000,
    HOUR: 60 * 60 * 1000,
    DAY: 24 * 60 * 60 * 1000,
    TWO_WEEKS: 14 * 24 * 60 * 60 * 1000
};

const LIMITS = {
    MESSAGE_FETCH: 100,               // 한 번에 가져올 최대 메시지 수
    BULK_DELETE_AGE: TIME.TWO_WEEKS   // bulkDelete 가능한 메시지 최대 나이
};

// ===== 설정 파일 경로 =====
const AUTO_CLEAN_FILE = path.join(__dirname, 'auto_clean.json');

// ===== 범용 설정 관리 함수 =====
function loadSettings(filePath, logPrefix) {
    try {
        if (fs.existsSync(filePath)) {
            return JSON.parse(fs.readFileSync(filePath, 'utf8'));
        }
    } catch (error) {
        console.error(`[${logPrefix}] 설정 불러오기 실패:`, error);
    }
    return {};
}

function saveSettings(filePath, settings, logPrefix) {
    try {
        fs.writeFileSync(filePath, JSON.stringify(settings, null, 2));
    } catch (error) {
        console.error(`[${logPrefix}] 설정 저장 실패:`, error);
    }
}

// 래퍼 함수 (기존 호출부 호환)
const loadAutoCleanSettings = () => loadSettings(AUTO_CLEAN_FILE, '자동청소');
const saveAutoCleanSettings = (settings) => saveSettings(AUTO_CLEAN_FILE, settings, '자동청소');

// 자동청소 설정 및 타이머 저장
let autoCleanSettings = loadAutoCleanSettings();
const autoCleanTimers = new Map();

// ===== 메시지 삭제 함수 =====
async function bulkDeleteMessages(channel, options = {}) {
    const { maxMessages = Infinity } = options;
    let totalDeleted = 0;
    let deletedInBatch;

    do {
        // 남은 삭제 개수만큼만 가져와 지정 개수를 초과하지 않도록 함
        const limit = Math.min(LIMITS.MESSAGE_FETCH, maxMessages - totalDeleted);
        const messages = await channel.messages.fetch({ limit });
        const cutoffTime = Date.now() - LIMITS.BULK_DELETE_AGE;
        const deletableMessages = messages.filter(msg => msg.createdTimestamp > cutoffTime);

        if (deletableMessages.size === 0) break;

        const deleted = await channel.bulkDelete(deletableMessages, true);
        deletedInBatch = deleted.size;
        totalDeleted += deletedInBatch;

        if (totalDeleted >= maxMessages) break;

    } while (deletedInBatch > 0);

    return totalDeleted;
}

// 채널 자동청소 실행
async function executeAutoClean(channelId) {
    try {
        const channel = await client.channels.fetch(channelId);
        if (!channel) {
            // 채널 삭제됨 - 설정 정리
            stopAutoCleanTimer(channelId);
            delete autoCleanSettings[channelId];
            saveAutoCleanSettings(autoCleanSettings);
            console.log(`[자동청소] 채널 삭제됨, 설정 제거: ${channelId}`);
            return;
        }

        const totalDeleted = await bulkDeleteMessages(channel);
        console.log(`[자동청소] #${channel.name}: ${totalDeleted}개 메시지 삭제됨`);

    } catch (error) {
        // 채널 접근 불가 시 설정 정리
        if (error.code === 10003 || error.code === 50001) {
            stopAutoCleanTimer(channelId);
            delete autoCleanSettings[channelId];
            saveAutoCleanSettings(autoCleanSettings);
            console.log(`[자동청소] 채널 접근 불가, 설정 제거: ${channelId}`);
            return;
        }
        console.error(`[자동청소] 에러 (${channelId}):`, error.message);
    }
}

// 자동청소 타이머 시작
function startAutoCleanTimer(channelId, intervalHours) {
    // 기존 타이머 제거
    if (autoCleanTimers.has(channelId)) {
        clearInterval(autoCleanTimers.get(channelId));
    }

    const intervalMs = intervalHours * 60 * 60 * 1000;
    const timer = setInterval(() => executeAutoClean(channelId), intervalMs);
    autoCleanTimers.set(channelId, timer);

    console.log(`[자동청소] 타이머 시작: ${channelId} (${intervalHours}시간 간격)`);
}

// 자동청소 타이머 중지
function stopAutoCleanTimer(channelId) {
    if (autoCleanTimers.has(channelId)) {
        clearInterval(autoCleanTimers.get(channelId));
        autoCleanTimers.delete(channelId);
        console.log(`[자동청소] 타이머 중지: ${channelId}`);
    }
}

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ]
});

// 슬래시 명령어 정의
const commands = [
    new SlashCommandBuilder()
        .setName('청소')
        .setDescription('메시지를 삭제합니다 (관리자 전용)')
        .addBooleanOption(option =>
            option.setName('전체삭제')
                .setDescription('14일 이내 모든 메시지 삭제')
                .setRequired(false)
        )
        .addIntegerOption(option =>
            option.setName('개수')
                .setDescription('삭제할 메시지 개수 (1-100, 기본값: 100)')
                .setMinValue(1)
                .setMaxValue(100)
                .setRequired(false)
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),
    new SlashCommandBuilder()
        .setName('자동청소')
        .setDescription('자동 메시지 청소를 설정합니다 (관리자 전용)')
        .addSubcommand(subcommand =>
            subcommand
                .setName('설정')
                .setDescription('자동청소를 설정합니다')
                .addChannelOption(option =>
                    option.setName('채널')
                        .setDescription('자동청소할 채널')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true)
                )
                .addIntegerOption(option =>
                    option.setName('간격')
                        .setDescription('청소 간격 (시간 단위)')
                        .setMinValue(1)
                        .setMaxValue(168)
                        .setRequired(true)
                )
        )
        .addSubcommand(subcommand =>
            subcommand
                .setName('해제')
                .setDescription('자동청소를 해제합니다')
                .addChannelOption(option =>
                    option.setName('채널')
                        .setDescription('자동청소를 해제할 채널')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true)
                )
        )
        .addSubcommand(subcommand =>
            subcommand
                .setName('목록')
                .setDescription('자동청소 설정 목록을 확인합니다')
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
].map(command => command.toJSON());

// 봇 준비 완료
client.once(Events.ClientReady, async () => {
    console.log(`${client.user.tag} 봇이 온라인입니다!`);

    // 슬래시 명령어 등록
    const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);

    try {
        console.log('슬래시 명령어 등록 중...');
        await rest.put(
            Routes.applicationCommands(client.user.id),
            { body: commands }
        );
        console.log('슬래시 명령어 등록 완료!');
    } catch (error) {
        console.error('명령어 등록 오류:', error);
    }

    // 저장된 자동청소 설정 복원
    for (const [channelId, settings] of Object.entries(autoCleanSettings)) {
        startAutoCleanTimer(channelId, settings.intervalHours);
    }
    console.log(`[자동청소] ${Object.keys(autoCleanSettings).length}개 채널 설정 복원됨`);
});

// 슬래시 명령어 처리
client.on('interactionCreate', async (interaction) => {
    if (!interaction.isChatInputCommand()) return;

    const { commandName } = interaction;

    // 청소 (메시지 삭제)
    if (commandName === '청소') {
        // 권한 체크
        if (!interaction.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
            await interaction.reply({
                content: '이 명령어를 사용할 권한이 없습니다. (메시지 관리 권한 필요)',
                ephemeral: true
            });
            return;
        }

        // 봇 권한 체크
        if (!interaction.guild.members.me.permissions.has(PermissionFlagsBits.ManageMessages)) {
            await interaction.reply({
                content: '봇에 메시지 관리 권한이 없습니다. 서버 설정에서 봇 권한을 확인해주세요.',
                ephemeral: true
            });
            return;
        }

        const isAll = interaction.options.getBoolean('전체삭제') || false;
        const amount = interaction.options.getInteger('개수') || 100;

        await interaction.deferReply({ ephemeral: true });

        try {
            const maxMessages = isAll ? Infinity : amount;
            const totalDeleted = await bulkDeleteMessages(interaction.channel, { maxMessages });

            console.log(`[청소] 총 ${totalDeleted}개 메시지 삭제됨`);

            await interaction.editReply({
                content: `${totalDeleted}개의 메시지를 삭제했습니다.\n(14일 이상 된 메시지는 삭제할 수 없습니다)`
            });

        } catch (error) {
            console.error('[청소] 에러:', error);
            await interaction.editReply({
                content: '메시지 삭제 중 오류가 발생했습니다.'
            });
        }
    }

    // 자동청소
    if (commandName === '자동청소') {
        const subcommand = interaction.options.getSubcommand();

        // 설정
        if (subcommand === '설정') {
            const channel = interaction.options.getChannel('채널');
            const intervalHours = interaction.options.getInteger('간격');

            // 설정 저장
            autoCleanSettings[channel.id] = {
                channelName: channel.name,
                guildId: interaction.guild.id,
                intervalHours: intervalHours,
                createdAt: new Date().toISOString()
            };
            saveAutoCleanSettings(autoCleanSettings);

            // 타이머 시작
            startAutoCleanTimer(channel.id, intervalHours);

            // 첫 실행 여부 확인
            await interaction.reply({
                content: `<#${channel.id}> 채널에 ${intervalHours}시간마다 자동청소가 설정되었습니다.\n지금 바로 청소를 실행하려면 \`/청소\` 명령어를 사용하세요.`,
                ephemeral: true
            });
        }

        // 해제
        if (subcommand === '해제') {
            const channel = interaction.options.getChannel('채널');

            if (!autoCleanSettings[channel.id]) {
                await interaction.reply({
                    content: `<#${channel.id}> 채널에는 자동청소가 설정되어 있지 않습니다.`,
                    ephemeral: true
                });
                return;
            }

            // 타이머 중지 및 설정 삭제
            stopAutoCleanTimer(channel.id);
            delete autoCleanSettings[channel.id];
            saveAutoCleanSettings(autoCleanSettings);

            await interaction.reply({
                content: `<#${channel.id}> 채널의 자동청소가 해제되었습니다.`,
                ephemeral: true
            });
        }

        // 목록
        if (subcommand === '목록') {
            const guildSettings = Object.entries(autoCleanSettings)
                .filter(([_, settings]) => settings.guildId === interaction.guild.id);

            if (guildSettings.length === 0) {
                await interaction.reply({
                    content: '설정된 자동청소가 없습니다.',
                    ephemeral: true
                });
                return;
            }

            const embed = new EmbedBuilder()
                .setColor(0x5865F2)
                .setTitle('🔄 자동청소 목록')
                .setDescription(guildSettings.map(([channelId, settings]) =>
                    `<#${channelId}> - **${settings.intervalHours}시간**마다`
                ).join('\n'))
                .setFooter({ text: `총 ${guildSettings.length}개 채널` })
                .setTimestamp();

            await interaction.reply({ embeds: [embed], ephemeral: true });
        }
    }
});

// 봇 로그인
client.login(process.env.DISCORD_TOKEN);
