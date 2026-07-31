require('dotenv').config();
const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, ActivityType } = require('discord.js');
const {
    joinVoiceChannel,
    createAudioPlayer,
    createAudioResource,
    getVoiceConnection,
    AudioPlayerStatus,
} = require('@discordjs/voice');
const ytdlp = require('yt-dlp-exec');

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
    ],
});

const serverQueues = new Map();

// Slash Komutları (/oynat, /atla, /dur, /yardım)
const commands = [
    new SlashCommandBuilder()
        .setName('oynat')
        .setDescription('Şarkı arar ve kuyruğa ekler (YouTube veya Spotify)')
        .addStringOption(option =>
            option.setName('sarki')
                .setDescription('Şarkı adı veya linki')
                .setRequired(true)),
    new SlashCommandBuilder()
        .setName('atla')
        .setDescription('Çalan şarkıyı atlar ve sıradakine geçer'),
    new SlashCommandBuilder()
        .setName('dur')
        .setDescription('Müziği durdurur, kuyruğu temizler ve kanaldan çıkar'),
    new SlashCommandBuilder()
        .setName('yardım')
        .setDescription('Botun komutlarını gösterir'),
].map(command => command.toJSON());

client.once('ready', async () => {
    console.log(`🤖 Bot aktif: ${client.user.tag}`);

    // Botun "Oynuyor /yardım" durumu
    client.user.setActivity('/yardım', { type: ActivityType.Playing });

    const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
    try {
        console.log('🔄 Slash komutları yükleniyor...');
        await rest.put(
            Routes.applicationCommands(client.user.id),
            { body: commands },
        );
        console.log('✅ Slash komutları başarıyla yüklendi!');
    } catch (error) {
        console.error(error);
    }
});

async function getSongInfo(query) {
    let target = query.startsWith('http') ? query : `ytsearch1:${query}`;
    const output = await ytdlp(target, {
        dumpSingleJson: true,
        noWarnings: true,
        preferFreeFormats: true,
    });

    const streamUrl = output.url || (output.entries && output.entries[0].url);
    const title = output.title || (output.entries && output.entries[0].title) || query;

    if (!streamUrl) throw new Error('Şarkı akış adresi bulunamadı!');
    return { title, streamUrl };
}

async function playNext(guildId, channel) {
    const serverQueue = serverQueues.get(guildId);
    if (!serverQueue || serverQueue.queue.length === 0) return;

    const song = serverQueue.queue[0];

    try {
        const { streamUrl } = await getSongInfo(song.query);
        const resource = createAudioResource(streamUrl);

        serverQueue.player.play(resource);
        serverQueue.connection.subscribe(serverQueue.player);

        channel.send(`🎶 Şimdi çalınıyor: **${song.title}**`);
    } catch (err) {
        console.error(err);
        channel.send(`❌ Şarkı oynatılırken hata oluştu: ${song.title}`);
        serverQueue.queue.shift();
        playNext(guildId, channel);
    }
}

client.on('interactionCreate', async (interaction) => {
    if (!interaction.isChatInputCommand()) return;

    const { commandName, guildId, member } = interaction;
    const voiceChannel = member.voice.channel;

    // YARDIM
    if (commandName === 'yardım') {
        await interaction.reply({
            content: '🤖 **Müzik Botu Komutları:**\n\n' +
                '`/oynat <şarkı>` - Şarkı çalar veya kuyruğa ekler.\n' +
                '`/atla` - Çalan şarkıyı atlar.\n' +
                '`/dur` - Botu kanaldan çıkarır ve kuyruğu sıfırlar.',
            ephemeral: true
        });
    }

    // OYNAT
    if (commandName === 'oynat') {
        if (!voiceChannel) return interaction.reply({ content: '❌ Önce bir ses kanalına girmelisin!', ephemeral: true });
        const query = interaction.options.getString('sarki');

        await interaction.deferReply();

        try {
            let serverQueue = serverQueues.get(guildId);
            let connection = getVoiceConnection(guildId);
            if (!connection) {
                connection = joinVoiceChannel({
                    channelId: voiceChannel.id,
                    guildId,
                    adapterCreator: interaction.guild.voiceAdapterCreator,
                    selfDeaf: true,
                });
            }

            let targetCheck = query.startsWith('http') ? query : `ytsearch1:${query}`;
            const tempOutput = await ytdlp(targetCheck, {
                dumpSingleJson: true,
                noWarnings: true,
                preferFreeFormats: true,
            });
            const songTitle = tempOutput.title || (tempOutput.entries && tempOutput.entries[0].title) || query;

            if (!serverQueue) {
                const player = createAudioPlayer();

                player.on(AudioPlayerStatus.Idle, () => {
                    const q = serverQueues.get(guildId);
                    if (q && q.queue.length > 0) {
                        q.queue.shift();
                        playNext(guildId, interaction.channel);
                    }
                });

                serverQueue = {
                    connection: connection,
                    player: player,
                    queue: [],
                };
                serverQueues.set(guildId, serverQueue);
            }

            serverQueue.queue.push({ query, title: songTitle });

            if (serverQueue.queue.length === 1) {
                await interaction.deleteReply().catch(() => {});
                playNext(guildId, interaction.channel);
            } else {
                await interaction.editReply(`➕ Kuyruğa eklendi (**Sıra #${serverQueue.queue.length}**): **${songTitle}**`);
            }

        } catch (err) {
            console.error(err);
            await interaction.editReply(`❌ Oynatma Hatası: ${err.message}`);
        }
    }

    // ATLA
    if (commandName === 'atla') {
        const serverQueue = serverQueues.get(guildId);
        if (!serverQueue || serverQueue.queue.length === 0) {
            return interaction.reply({ content: '❌ Atlanacak şarkı yok!', ephemeral: true });
        }

        serverQueue.player.stop();
        await interaction.reply('⏭️ Şarkı atlandı.');
    }

    // DUR
    if (commandName === 'dur') {
        const serverQueue = serverQueues.get(guildId);
        if (serverQueue) {
            serverQueue.queue = [];
            serverQueue.player.stop();
        }

        const connection = getVoiceConnection(guildId);
        if (connection) connection.destroy();

        serverQueues.delete(guildId);
        await interaction.reply('⏹️ Müzik durduruldu ve kanaldan çıkıldı.');
    }
});

client.login(process.env.DISCORD_TOKEN);