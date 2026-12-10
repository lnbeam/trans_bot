import { SlashCommandBuilder } from "discord.js";

export const meetingCommand = new SlashCommandBuilder()
  .setName("meeting")
  .setDescription("Record and transcribe a voice meeting")
  .setDescriptionLocalizations({ uk: "Запис і транскрипція мітингу" })
  .addSubcommand((sub) =>
    sub
      .setName("start")
      .setDescription("Join your voice channel and start recording")
      .setDescriptionLocalizations({
        uk: "Зайти у твій голосовий канал і почати запис",
      })
      .addStringOption((option) =>
        option
          .setName("title")
          .setDescription("Meeting title (optional)")
          .setDescriptionLocalizations({ uk: "Назва мітингу (необов'язково)" })
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("stop")
      .setDescription("Stop recording and make the meeting notes")
      .setDescriptionLocalizations({
        uk: "Завершити запис і зробити документ",
      }),
  )
  .addSubcommand((sub) =>
    sub
      .setName("pause")
      .setDescription("Pause recording, the meeting continues")
      .setDescriptionLocalizations({ uk: "Пауза: голос не записується" }),
  )
  .addSubcommand((sub) =>
    sub
      .setName("resume")
      .setDescription("Continue recording after a pause")
      .setDescriptionLocalizations({ uk: "Продовжити запис після паузи" }),
  )
  .addSubcommand((sub) =>
    sub
      .setName("status")
      .setDescription("What is being recorded right now")
      .setDescriptionLocalizations({ uk: "Що зараз записується" }),
  );

export const roleCommand = new SlashCommandBuilder()
  .setName("role")
  .setDescription("Roles of people in meeting notes")
  .setDescriptionLocalizations({ uk: "Ролі людей у документах мітингів" })
  .addSubcommand((sub) =>
    sub
      .setName("set")
      .setDescription("Set someone's role, e.g. Producer, Lead Programmer")
      .setDescriptionLocalizations({
        uk: "Задати роль, напр. Producer, Lead Programmer",
      })
      .addUserOption((option) =>
        option.setName("user").setDescription("Who").setRequired(true),
      )
      .addStringOption((option) =>
        option
          .setName("role")
          .setDescription("Role")
          .setRequired(true)
          .setMaxLength(60),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("remove")
      .setDescription("Remove someone's role")
      .setDescriptionLocalizations({ uk: "Прибрати роль" })
      .addUserOption((option) =>
        option.setName("user").setDescription("Who").setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("list")
      .setDescription("All roles on this server")
      .setDescriptionLocalizations({ uk: "Усі ролі на сервері" }),
  );

export const commandDefinitions = [
  meetingCommand.toJSON(),
  roleCommand.toJSON(),
];
