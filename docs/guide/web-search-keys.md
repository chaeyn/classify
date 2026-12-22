# Set up web search keys

Bots search the web with your own provider keys. Keys stay on Classify Server, and Classify pays for no searches. Until you add a provider, bots cannot search the web. [한국어](../ko/guide/web-search-keys.md)

## Add a provider

1. Open **Settings** from the account menu at the bottom of the sidebar, then **Web search** (under **Bots**).
2. Under **Add a provider**, pick one and click **Add**.
3. Paste the key and click **Save**. Classify shows **Checking…** while it tests the key.

| Provider | What it is | You need |
| --- | --- | --- |
| Exa | Search with page text included | An Exa API key |
| Brave | An independent web index | A Brave Search API key |
| Tavily | Search made for AI tools | A Tavily API key |
| Google | Google Search through Gemini | A Google API key already added in **Models** |
| SearXNG | Your own SearXNG server, free and unlimited | The **Server address** (a full `http://` or `https://` address) and an optional **Token** |

For SearXNG, turn on the JSON format in its settings (`search: formats: json`), or the check fails. For Google, add the key in **Settings → Models** first. If that key is later removed there, remove Google here and add it again.

## Order

Bots try providers in the order listed, and the first is the default. Use **Move up** and **Move down** to change it. **Remove** deletes a provider and its key.

## Usage

A provider with a free amount shows its use, as **N of M free searches this month**, and a warning when you are near it. **Settings → Usage** shows web search beside model use.
