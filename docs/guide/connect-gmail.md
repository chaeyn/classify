# Connect Gmail

Connect a Google account so a bot can read your mail and leave replies as drafts. It takes about 2 minutes. [한국어](../ko/guide/connect-gmail.md)

You need Classify connected to a server (see [Install Classify](../install.md)).

## Steps

1. Click **Connect apps** in the sidebar.
2. Open **Gmail**.
3. Click **Connect**. Classify opens your browser. Pick the Google account and allow access. Classify shows **Connecting…** until you are done.
4. Until Google verifies Classify, Google's page warns that the app is not verified: choose **Advanced**, then **Go to Classify**. You do this once for each account.

The account now shows under **Accounts**. Ask the bot to look at your mail to try it.

## More than one account

Click **Add account** under **Accounts** and sign in with the other Google account. Classify uses the same Google client for every account. The label field is optional: leave it blank to name the account from the part before the `@`, or type a short label such as `work` (lowercase letters, digits, and hyphens). The first account is the **Default**. Use **Make default** to change it. Under **Notes for bots**, write what an account is for, such as "the company workspace", so a bot picks the right one.

## What the bot can do

Under **Permissions**, each tool has a rule. Read tools run freely. Tools that write, send, or cannot be undone ask first. A reply to another person stops as a draft card for you to approve, in every permission mode.

## When it does not work

- **Sign in again.** If an account needs attention, the sidebar shows a count next to **Connect apps**. Open it and use **Sign in again**.
- **Own Google client.** If this build has no built-in Google client, or you want your own Google Cloud project, open **Use my own Google client** and follow its steps: create a Desktop app client in the Google Cloud console, then paste its client ID and client secret. A personal client serves only the account that created it.
- **Gateway URL.** Until 2027-02-01 you can also sign in through a Google gateway you run or were invited to. In **Connect apps**, open **Gmail**, paste its address (https, or http only on localhost) into **Gateway URL**, and press **Connect**. Mail then passes through the gateway. To run your own gateway, see [Host your own Google gateway](../self-hosting-google-gateway.md).

Sign-ins and secrets stay on Classify Server. They are never shown again or sent to a bot. **Sign out** deletes the account's credential from the server.
