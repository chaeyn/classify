# Make a routine

A routine runs a prompt for a bot on a schedule and posts a card in the bot's chat. Classify Server runs it, so it runs while the app is closed. [한국어](../ko/guide/make-a-routine.md)

## Steps

1. Open the bot's menu in the sidebar and choose **Bot info**.
2. Under **Routines**, click **New routine**.
3. Fill in the form.
   - **Name**: what the card is called.
   - **Prompt**: what the bot should do on each run. Write it as you would ask in chat.
   - **Schedule kind**: **Weekly**, **Interval**, or **Once**.
4. Set the schedule.
   - **Weekly**: pick the days and one or more times. Several times must share the same minutes (such as 9:00 and 12:00) or the same hour.
   - **Interval**: pick a whole number of minutes or hours, one week at most.
   - **Once**: pick a date and time in the future.
5. Click **Create routine**.

Times use the time zone shown in the form, which is this computer's.

You can also ask the bot in chat to create, change, pause, or delete a routine. It posts a card such as **Routine created** when it does.

## After it exists

Each row in **Routines** shows the last result (**Last run ok**, **Last run failed**, or **Last run skipped**) or **No runs yet**.

- Use the switch to turn a routine off. A paused routine shows **Paused**.
- Click **Run now** to start it once and see its card in the chat.
- Open the row to edit it. **Delete routine** removes it and keeps its past cards.

A routine that runs on a trigger, or on a schedule Classify cannot read (a custom cron expression, or an interval under a minute), can be run and switched but not edited here.

If the main device is asleep or off, nothing runs. See [How Classify works](../how-classify-works.md#the-parts).
