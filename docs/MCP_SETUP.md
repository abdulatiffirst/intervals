# Connect ChatGPT, Claude and Gemini

Intervals contains its own MCP server. Assistants can read and change your topics, reviews, categories, tags, schedule and settings, using the same rules as the app.

> **Awaiting your accounts:** the server, its sign-in and all tools are tested on this PC with the official MCP client library. No real ChatGPT, Claude or Gemini account has been connected yet. The menus below come from each provider's documentation and may change.

## 1. How it works

The assistant calls the MCP server, which uses the same service functions and database as the web app. The server is stateless and speaks **Streamable HTTP**. Secrets are never available to it: no keys, passwords or Google tokens can be read through any tool.

## 2. Addresses

Replace `https://<your-address>` with your `APP_URL`.

| Address | Purpose |
|---|---|
| `/mcp` | **The server address to give to an assistant** (POST) |
| `/.well-known/oauth-protected-resource/mcp` | Tells the assistant where to sign in |
| `/.well-known/oauth-authorization-server` | Sign-in capabilities |
| `/oauth/register`, `/oauth/token`, `/oauth/revoke` | Used by assistants automatically |
| `/authorize` | The page where you press **Allow** |

## 3 and 4. Requirements

No extra variables. The app must be deployed ([DEPLOYMENT.md](DEPLOYMENT.md)) and `APP_URL` must be its public https address. `http://localhost:5173/mcp` works only for programs on this PC, such as Gemini CLI or Claude Code.

## 5. Sign-in

OAuth 2.1 with PKCE. The assistant registers itself (dynamic client registration), opens Intervals, and you press **Allow**. Access lasts an hour and is renewed for up to 90 days of inactivity. **Integrations → Connections** lists what is connected, and **Revoke** ends it at once. An allowed assistant can change and delete everything in Intervals, so allow only those you started yourself.

Programs without sign-in support can use a token: **Integrations → Create token**, then send `Authorization: Bearer iv_pat_…`.

## 6. ChatGPT

1. Open <https://chatgpt.com/plugins>, press **+**, then **Add custom MCP server**. Your plan may restrict this; the documentation pages I read do not list the plans.
2. Name: `Intervals`. Connection: **Server URL**, `https://<your-address>/mcp`. Authentication: **OAuth**.
3. Accept the warning, create and install it.
4. Sign in to Intervals and press **Allow**.
5. In a chat, type `@Intervals`. Changes ask for confirmation.

## 7. Claude

1. Open <https://claude.ai/customize/connectors> → **+ Add** → **Add custom connector**.
2. URL: `https://<your-address>/mcp` → Continue. Name: `Intervals`.
3. Sign-in method **OAuth**, **Automatic registration (DCR)** → **Add** → **Connect**.
4. Sign in to Intervals and press **Allow**.

The free plan allows one custom connector. The address must use the normal https port. Claude Code:

```powershell
claude mcp add --transport http intervals https://<your-address>/mcp
```

Then run `/mcp` in Claude Code to sign in.

## 8. Gemini

**Gemini app:** <https://gemini.google.com> → Settings → **Connected Apps** → **Custom apps** → **Add a custom app** → `https://<your-address>/mcp` → Next → **Allow**. Google currently limits this to personal accounts of adults in the US, in English, with activity history on.

**Gemini CLI** works without these limits, also with localhost:

```powershell
gemini mcp add -s user --transport http intervals https://<your-address>/mcp
```

Start `gemini` and run `/mcp auth intervals`. A browser opens; press **Allow**.

## 9. Test reading and writing

Ask the assistant, one after another:

1. "Which topics are due today in Intervals?" Compare with the Dashboard.
2. "Add the topic *MCP test* with the notes *one* and *two*." It appears under Topics.
3. "Move the next review of *MCP test* to tomorrow at 18:00." Check the calendar.
4. "Delete *MCP test*."

### The 25 tools

| Kind | Tools |
|---|---|
| Read | `list_topics`, `search_topics`, `get_topic`, `list_categories`, `list_tags`, `get_review_history`, `get_memory_state`, `get_schedule`, `get_statistics`, `get_settings` |
| Write | `create_topic`, `update_topic`, `archive_topic`, `create_category`, `update_category`, `create_tag`, `rename_tag`, `record_review`, `correct_review`, `update_next_review`, `update_settings` |
| Delete | `delete_topic`, `delete_category`, `delete_tag`, `delete_review` |

They carry the standard read-only and destructive marks, so an assistant can ask before changing something. A second `record_review` for the same topic within two minutes is refused unless it has its own `operation_id`; this stops accidental repeats.

## 10. Errors

| Problem | Solution |
|---|---|
| The assistant cannot reach the server | Open `https://<your-address>/.well-known/oauth-authorization-server`. It must show JSON whose `issuer` equals your address. If not, correct `APP_URL` and deploy again |
| 401 | Expected without sign-in. Reconnect the assistant |
| "This assistant is not registered" | Remove the connector in the assistant and add it again |
| "The return address does not match" | The same |
| "This request is not valid" | Start from the assistant, not from an old browser tab |
| 405 in a browser | Normal: `/mcp` accepts only POST |
| Client asks for a client ID | Choose automatic registration (DCR). Client ID metadata documents are not supported |
| A change does not appear | Reload the page. Open pages refresh every five minutes |

Sources: [ChatGPT](https://developers.openai.com/api/docs/guides/developer-mode.md), [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), [Gemini app](https://support.google.com/gemini/answer/17209137?hl=en), [Gemini CLI](https://geminicli.com/docs/tools/mcp-server.md).
