/**
 * In-app help: one entry per concept, each with a plain definition and a worked example.
 * The header's help button shows the entry for the current page; `/help` lists them all.
 * Examples are seed-style data (real services, real flows), never logic.
 */

export type HelpStage = "in" | "sort" | "store" | "out" | "setup";

export type HelpTopic = {
  id: HelpId;
  /** The name the UI uses. */
  title: string;
  /** One line: what it is. */
  tagline: string;
  /** A short paragraph: what it does and when to reach for it. */
  what: string;
  /** A real flow, step by step. */
  example: { title: string; steps: string[] };
  /** Where it sits in the flow. */
  stage: HelpStage;
  /** What feeds it and what it feeds. */
  connects?: { from?: string; to?: string };
  /** The name in the API, MCP and docs, when it differs from the UI's. */
  apiName?: string;
  /** Where to set one up. */
  page?: string;
  related: HelpId[];
};

export type HelpId =
  | "workspace"
  | "dashboard"
  | "inbox"
  | "map"
  | "list"
  | "type"
  | "record"
  | "trait"
  | "library"
  | "needsFixing"
  | "lookup"
  | "category"
  | "rule"
  | "classifier"
  | "history"
  | "accuracy"
  | "destination"
  | "trigger"
  | "digest"
  | "log"
  | "import"
  | "export"
  | "backup"
  | "app"
  | "account"
  | "website"
  | "agent"
  | "apiKey"
  | "mapping";

export const STAGES: Array<{ id: HelpStage; label: string; blurb: string }> = [
  {
    id: "in",
    label: "1. Data comes in",
    blurb: "Links you share or paste, forwarded emails, files and APIs you import.",
  },
  {
    id: "sort",
    label: "2. It gets sorted",
    blurb: "Rules and (optionally) AI decide what each inbox item is. You review the rest.",
  },
  {
    id: "store",
    label: "3. It's stored as records",
    blurb: "Records of types you define, with views, lookups and a dashboard.",
  },
  {
    id: "out",
    label: "4. Data goes out",
    blurb: "Sends to other apps, automatic triggers, scheduled digests and CSV exports.",
  },
  {
    id: "setup",
    label: "Connections and settings",
    blurb: "The apps, websites and keys everything above uses.",
  },
];

const TOPICS: HelpTopic[] = [
  {
    id: "workspace",
    title: "Workspace",
    tagline: "A separate, switchable space with its own everything.",
    what: "Types, records, categories, rules, connections and keys all belong to one workspace and never leak into another. Switch from the top of the sidebar.",
    example: {
      title: "Keeping NSFW links apart",
      steps: [
        "Create a second workspace called NSFW and hide it from search.",
        "Connect the VB app only in that workspace.",
        "Links shared into NSFW go to VB's wishlist; your Personal workspace never sees them.",
      ],
    },
    stage: "setup",
    page: "/settings/workspace",
    related: ["inbox", "type", "backup"],
  },
  {
    id: "dashboard",
    title: "Home",
    tagline: "Tiles that answer \u201cwhat needs me today?\u201d at a glance.",
    what: "Each tile is a saved query over one type (a list or a count) or the inbox's health. Tiles render live every time you open the page, and digests reuse them.",
    example: {
      title: "A morning view",
      steps: [
        "Add a list tile: Bills where due \u2264 today, sorted by due date.",
        "Add a count tile: Movies with status \u201cwant\u201d.",
        "Add an inbox tile to see how many links are waiting for you.",
        "Later, pick the same tiles for a 7am digest sent to your phone.",
      ],
    },
    stage: "store",
    connects: { from: "Records", to: "Digests" },
    apiName: "dashboard tiles",
    page: "/dashboard",
    related: ["digest", "type"],
  },
  {
    id: "inbox",
    title: "Inbox",
    tagline: "Everything you capture lands here first, instantly.",
    what: "Share from iOS, paste on the web, forward an email or POST to the API: each becomes an inbox item right away, then gets sorted into a category. Anything the rules and AI can't settle waits in the inbox for one tap from you.",
    example: {
      title: "A TikTok recipe",
      steps: [
        "Share a TikTok from the iOS app: it's in the inbox in under a second.",
        "The caption is read (signals) and a rule or the AI picks the Recipe category.",
        "Recipe sends it to Recitree's import-url, so the recipe shows up in Recitree.",
        "An IMDb link instead might stop here and ask: TV show or Movie?",
      ],
    },
    stage: "in",
    connects: { from: "Share sheet, paste, email, API, agents", to: "Categories" },
    apiName: "inbox items",
    page: "/inbox",
    related: ["category", "rule", "classifier", "history"],
  },
  {
    id: "map",
    title: "Map",
    tagline: "The whole workspace on one canvas: what comes in, where it's stored, where it goes.",
    what: "Every source, category, type and output as a node, with the connections between them. Click anything to see it, or draw a line to connect two things.",
    example: {
      title: "Answering \u201cwhy did this end up in Recitree?\u201d",
      steps: [
        "Open the map and find the Recitree app on the right.",
        "Follow the line back: Recitree \u2190 \u201cImport recipe\u201d destination \u2190 Recipe category \u2190 the tiktok.com rule.",
        "Click the rule to change it.",
      ],
    },
    stage: "setup",
    page: "/map",
    related: ["inbox", "category", "destination", "trigger"],
  },
  {
    id: "type",
    title: "Type",
    tagline: "The shape of a kind of thing you keep: its fields.",
    what: "You define types (Movie, Restaurant, Bill\u2026) from fields like text, rating, status, date, place or link. Each type gets its own table, views, form and plain SQL view. Nothing is hard-coded: a new type never needs a deploy.",
    example: {
      title: "A Restaurants list",
      steps: [
        "New type \u201cRestaurant\u201d: name, cuisine (choice), place (geo), rating, status (want to go / been).",
        "Add a map view and a board view grouped by status.",
        "Shared Google Maps links can now become Restaurant records.",
      ],
    },
    stage: "store",
    connects: { from: "Categories, imports", to: "Triggers, exports, dashboard" },
    page: "/types",
    related: ["list", "record", "trait", "library", "lookup"],
  },
  {
    id: "list",
    title: "List",
    tagline: "Lines of text, like any bulleted list.",
    what: "Type to add or edit, Enter for the next line, paste several lines at once, drag to reorder. Underneath, a list is a type with one text field, so you can add fields to it later: each item then opens as a record, and the list gets a table and other views. The type's display field decides which field the list shows and types into.",
    example: {
      title: "Gift ideas that grew",
      steps: [
        "Make the list \u201cGift ideas\u201d and paste a few lines from your notes.",
        "Later, add the fields \u201cFor\u201d (choice) and \u201cPrice\u201d (money).",
        "The list still works as before; each item now opens to fill those in, and a board groups them by person.",
      ],
    },
    stage: "store",
    connects: { from: "Typing, categories, imports", to: "Triggers, exports, dashboard" },
    apiName: "type with settings.list",
    page: "/lists",
    related: ["type", "record"],
  },
  {
    id: "record",
    title: "Record",
    tagline: "One saved item of a type.",
    what: "A record holds values for its type's fields. Records that don't fully validate are still saved (nothing is ever dropped) and show up under Needs fixing.",
    example: {
      title: "One movie",
      steps: [
        "\u201cPerfect Days\u201d, a Movie record with status \u201cwant\u201d.",
        "A TMDB lookup fills its poster, year and director.",
        "Setting status to \u201cwatched\u201d fires a trigger that logs it to n8n.",
      ],
    },
    stage: "store",
    page: "/types",
    related: ["type", "needsFixing", "trigger"],
  },
  {
    id: "trait",
    title: "Trait",
    tagline: "A reusable bundle of fields you can add to many types.",
    what: "Define fields once (e.g. Trackable = status + started + finished) and copy them into any type. When the trait changes, each type gets a reviewable diff instead of silent edits.",
    example: {
      title: "One \u201cprogress\u201d shape for all media",
      steps: [
        "Create the trait Trackable: status (want / in progress / done), started, finished.",
        "Add it to Book, Movie and TV show.",
        "A single dashboard tile can now show \u201cin progress\u201d across all three.",
      ],
    },
    stage: "store",
    page: "/traits",
    related: ["type", "library"],
  },
  {
    id: "library",
    title: "Type library",
    tagline: "Ready-made types you can copy in with one click.",
    what: "Starter types with sensible fields and views. Copying one into your workspace makes it yours to edit; the library itself never changes your data.",
    example: {
      title: "Skipping the setup",
      steps: [
        "Open the library and copy \u201cBook\u201d.",
        "It arrives with author, rating, status and a gallery view.",
        "Rename or drop fields as you like.",
      ],
    },
    stage: "store",
    page: "/types/library",
    related: ["type", "trait"],
  },
  {
    id: "needsFixing",
    title: "Needs fixing",
    tagline: "Records that saved but don't match their type's rules.",
    what: "Validation is lenient: a record missing a required field, or with a value of the wrong shape, still saves, and is flagged here so you can fix it when convenient.",
    example: {
      title: "A half-imported row",
      steps: [
        "A Goodreads CSV row has no title.",
        "The import keeps it and flags it instead of failing the whole file.",
        "Open it from Needs fixing, add the title, and the flag clears.",
      ],
    },
    stage: "store",
    page: "/needs-fixing",
    related: ["record", "import"],
  },
  {
    id: "lookup",
    title: "Lookup",
    tagline: "Fills a record's fields from an outside source like TMDB or Open Library.",
    what: "A lookup searches a service with the record's title (or reads its URL), shows you the proposed values next to the current ones, and applies only what you tick. It can also run on capture to fill empty fields automatically.",
    example: {
      title: "Movie details from TMDB",
      steps: [
        "Add a lookup from the TMDB preset to the Movie type, with your TMDB account.",
        "On a record, click Look up: pick \u201cPerfect Days (2023)\u201d from the results.",
        "Review poster, year and runtime, then apply. The TMDB id is kept so Refresh works later.",
      ],
    },
    stage: "store",
    connects: { from: "An outside API or web page", to: "Record fields" },
    apiName: "enrichers",
    page: "/enrichers",
    related: ["type", "account", "app"],
  },
  {
    id: "category",
    title: "Category",
    tagline: "Something an inbox item can be filed as, and what happens when it is.",
    what: "A category says what to do with an item: create a record of a type, send it to a destination, or both. Categories can be nested (Media \u203a Book / TV show / Movie). Rules and the AI choose between them; their descriptions help the AI.",
    example: {
      title: "The Recipe category",
      steps: [
        "Category \u201cRecipe\u201d: no record, send to the \u201cImport into Recitree\u201d destination.",
        "Category \u201cMedia \u203a Movie\u201d: create a Movie record with status \u201cwant\u201d.",
        "A rule sends every tiktok.com recipe to Recipe; IMDb links get narrowed to Movie vs TV show.",
      ],
    },
    stage: "sort",
    connects: { from: "Inbox, via rules and AI", to: "Types and destinations" },
    apiName: "routes",
    page: "/routes",
    related: ["rule", "classifier", "inbox", "destination"],
  },
  {
    id: "rule",
    title: "Rule",
    tagline: "If an item matches X, file it as Y (or narrow it to a few choices).",
    what: "Rules are checked first, in order, and always applied automatically. A rule can pick one category outright, or narrow the options so you or the AI only choose between a few.",
    example: {
      title: "Two everyday rules",
      steps: [
        "host = \u201crecitree.akucz.com\u201d or caption mentions \u201cingredients\u201d \u2192 Recipe.",
        "host = \u201cimdb.com\u201d \u2192 narrow to Movie or TV show.",
        "After you file 3+ links from one site the same way, a rule is suggested for you.",
      ],
    },
    stage: "sort",
    connects: { from: "Inbox item signals", to: "Categories" },
    page: "/rules",
    related: ["category", "classifier", "history"],
  },
  {
    id: "classifier",
    title: "Sorting (classifier)",
    tagline: "Rules first, then page facts, then (optionally) AI.",
    what: "Each inbox item is read for facts (title, caption, site, structured data), checked against rules, and if still open, the AI picks among the remaining categories only. It auto-files at 60% confidence or more; below that it pre-selects its guess for you. With AI off, unsure items simply wait for you.",
    example: {
      title: "An IMDb link",
      steps: [
        "Facts: host imdb.com, JSON-LD @type TVSeries.",
        "The IMDb rule narrows it to Movie or TV show.",
        "The AI picks TV show at 92% and files it; you'd only see it if it were below 60%.",
      ],
    },
    stage: "sort",
    page: "/routes",
    related: ["rule", "category", "accuracy"],
  },
  {
    id: "history",
    title: "Sorting history",
    tagline: "Every filing decision, who made it and why.",
    what: "A log of each decision: by a rule, by the AI (with its confidence) or by you, with the facts and choices it saw. Use it to spot categories the AI confuses and to write better rules.",
    example: {
      title: "Tuning a category",
      steps: [
        "Filter by \u201cdecided by AI\u201d: several Letterboxd links went to TV show.",
        "Add \u201cfilms only\u201d to Movie's description, or add a letterboxd.com rule.",
      ],
    },
    stage: "sort",
    apiName: "decisions",
    page: "/decisions",
    related: ["accuracy", "rule", "classifier"],
  },
  {
    id: "accuracy",
    title: "Accuracy tests",
    tagline: "Replays your past choices to measure how well the AI would sort them today.",
    what: "An accuracy test takes items you filed by hand and asks the current AI model to file them again, then reports how often it agreed, per category. Use it before switching models or after editing descriptions.",
    example: {
      title: "Trying a cheaper model",
      steps: [
        "Run a test on the last 200 hand-filed items with the current model: 91%.",
        "Run it again with a smaller model: 84%, mostly Movie vs TV show.",
        "Keep the current model, or improve those two descriptions and re-test.",
      ],
    },
    stage: "sort",
    apiName: "evals",
    page: "/decisions/evals",
    related: ["history", "classifier"],
  },
  {
    id: "destination",
    title: "Destination",
    tagline: "A saved way to send something to another app.",
    what: "A destination is one action of a connected app (say, Recitree's \u201cimport URL\u201d), the account to use, and a mapping that shapes your record or link into what the action expects. Categories, triggers, digests and the Send button all go through destinations.",
    example: {
      title: "Import into Recitree",
      steps: [
        "Pick the Recitree app's \u201cPOST /recipes/import-url\u201d action and your Recitree account.",
        'Mapping: { "url": url }.',
        "Use it from the Recipe category, or send any record by hand. Each send is logged and retried on failure.",
      ],
    },
    stage: "out",
    connects: { from: "Categories, triggers, digests, Send", to: "An app's action" },
    page: "/destinations",
    related: ["app", "trigger", "digest", "mapping", "log"],
  },
  {
    id: "trigger",
    title: "Trigger",
    tagline: "When a record reaches a state, send it somewhere automatically.",
    what: "A trigger watches one type for a condition and fires once when it becomes true (on create, or after an edit), then sends through a destination. Editing a record that stays in that state doesn't send again.",
    example: {
      title: "Restaurant visits to a calendar",
      steps: [
        "Type Restaurant, condition: status = \u201cbooked\u201d and a date is set.",
        "Destination: an n8n webhook that creates a Google Calendar event.",
        "Change a restaurant to booked: one event is created, once.",
      ],
    },
    stage: "out",
    connects: { from: "Record changes", to: "Destinations" },
    page: "/triggers",
    related: ["destination", "type", "log"],
  },
  {
    id: "digest",
    title: "Digest",
    tagline: "Some dashboard tiles, sent to you on a schedule.",
    what: "A digest renders chosen tiles as Markdown daily or weekly at a local hour, and sends it through a destination (a push service, a chat webhook, a to-do app). Empty digests are skipped by default.",
    example: {
      title: "A 7am phone notification",
      steps: [
        "Tiles: \u201cBills due this week\u201d and \u201cInbox waiting\u201d.",
        "Daily at 7:00, Europe/London.",
        "Destination: an ntfy webhook, so it arrives as a push notification.",
      ],
    },
    stage: "out",
    connects: { from: "Dashboard tiles", to: "Destinations" },
    page: "/digests",
    related: ["dashboard", "destination"],
  },
  {
    id: "log",
    title: "Send log",
    tagline: "Every call to another app, with its result.",
    what: "Each send (by hand, from a category, trigger or digest) is a run: queued, running, then succeeded or failed with its request log. Network errors and 5xx responses retry automatically; you can retry the rest by hand.",
    example: {
      title: "Recitree was down",
      steps: [
        "Three recipe sends show \u201cretrying\u201d, then \u201cfailed\u201d with HTTP 503.",
        "The Recitree app's health turns red.",
        "Once it's back, retry them from here.",
      ],
    },
    stage: "out",
    apiName: "runs",
    page: "/runs",
    related: ["destination", "app"],
  },
  {
    id: "import",
    title: "Import",
    tagline: "Bring many records in at once from a CSV, a JSON file or an API.",
    what: "An import maps each row onto a type's fields. It's saved, so you can run it again: rows are matched to existing records by a field instead of duplicated. API imports can run hourly or daily.",
    example: {
      title: "Leaving Goodreads",
      steps: [
        "Upload your Goodreads export CSV and pick the Book type.",
        "Check the suggested mapping in the preview (title, author, rating, shelf \u2192 status).",
        "Match on ISBN, so re-importing next month updates instead of duplicating.",
      ],
    },
    stage: "in",
    connects: { from: "A file or URL", to: "Records of one type" },
    apiName: "importers",
    page: "/importers",
    related: ["type", "mapping", "export"],
  },
  {
    id: "export",
    title: "Export",
    tagline: "Turn a type's records into a CSV another app can import.",
    what: "An export picks a type, an optional filter and a column mapping, and produces a CSV on demand. Use it to back-sync apps with no API.",
    example: {
      title: "Back to Goodreads",
      steps: [
        "Export Book records where status = done, in Goodreads' import format.",
        "Download and upload it to Goodreads to keep your profile current.",
      ],
    },
    stage: "out",
    connects: { from: "Records of one type", to: "A CSV file" },
    apiName: "exporters",
    page: "/exporters",
    related: ["import", "mapping", "backup"],
  },
  {
    id: "backup",
    title: "Backup",
    tagline: "The whole workspace as one file, and restore it as a new workspace.",
    what: "A backup contains types, records, uploaded files, categories, rules and settings. Credentials are never included. Restoring creates a fresh workspace from it with new ids.",
    example: {
      title: "Before a big change",
      steps: [
        "Download a backup of Personal.",
        "Restore it as \u201cPersonal (test)\u201d and try the change there first.",
      ],
    },
    stage: "out",
    apiName: "workspace exports",
    page: "/settings/export",
    related: ["workspace", "export"],
  },
  {
    id: "app",
    title: "App",
    tagline: "Another service the hub can call, with its list of actions.",
    what: "Add an app from its OpenAPI spec (every endpoint becomes an action) or as a webhook (one action that POSTs JSON). Apps show their health from recent sends. Destinations use one action of an app.",
    example: {
      title: "Adding Recitree",
      steps: [
        "Add app \u2192 OpenAPI \u2192 https://recitree.akucz.com/api/openapi.json.",
        "Its actions appear: import URL, list recipes, \u2026",
        "Add an account with your Recitree API key, then make a destination.",
        "Or add an n8n webhook URL as an app for anything else.",
      ],
    },
    stage: "setup",
    connects: { to: "Destinations, lookups, imports" },
    apiName: "connectors",
    page: "/connectors",
    related: ["account", "destination", "website"],
  },
  {
    id: "account",
    title: "Account",
    tagline: "The credentials for one app: an API key, an OAuth sign-in, or a website login.",
    what: "Keys are encrypted and never shown again after you save them. OAuth accounts and website logins live in Scrape Weaver, which keeps their tokens and sessions; you connect them on Weaver's page, and an account here only points at one. A workspace can hold several per app (say, two Todoist logins). Destinations, lookups and imports pick which account to use.",
    example: {
      title: "Recitree's API key",
      steps: [
        "On the Recitree app, add an account and paste the key.",
        "Only a masked hint (\u2026a1f3) is shown from then on.",
      ],
    },
    stage: "setup",
    page: "/connectors",
    related: ["app", "website"],
  },
  {
    id: "website",
    title: "Website",
    tagline: "A site with no API, from Scrape Weaver.",
    what: "Scrape Weaver keeps how to sign in to a website, your logins and their sessions, and the capabilities that read or change things there. Connect the workspace to Weaver once (Workspace settings), then add a website: Weaver's page asks which logins to share, and those become accounts here. Passwords and sessions never leave Weaver.",
    example: {
      title: "Your library's loans page",
      steps: [
        "In Scrape Weaver, add the library's site, a login, and a \u201cList loans\u201d capability.",
        "Here, add the website: on Weaver's page, pick the site and share your login.",
        "A website import can now read your current loans daily as that login.",
      ],
    },
    stage: "setup",
    apiName: "sites",
    page: "/sites",
    related: ["account", "import"],
  },
  {
    id: "agent",
    title: "Agent access",
    tagline: "Let an AI assistant read this workspace and suggest additions.",
    what: "An agent token lets an MCP client (Claude, for example) search your records and types in one workspace. If allowed, it can propose records or sends; proposals wait in your inbox until you accept them.",
    example: {
      title: "\u201cWhat restaurants did I want to try in Lisbon?\u201d",
      steps: [
        "Create a token here and add it to Claude as an MCP server.",
        "Ask the question: Claude searches your Restaurant records.",
        "With proposals on, \u201csave this place\u201d appears in your inbox for one-tap approval.",
      ],
    },
    stage: "in",
    connects: { to: "Inbox (proposals)" },
    apiName: "agent tokens, MCP",
    page: "/settings/agents",
    related: ["inbox", "apiKey"],
  },
  {
    id: "apiKey",
    title: "API key",
    tagline: "A key for your own scripts to use the full API as you.",
    what: "API keys authenticate REST and RPC calls across your workspaces (pick one with the x-workspace-id header). Use them for n8n, shortcuts or scripts. For AI assistants, prefer agent access: it's read-only and limited to one workspace.",
    example: {
      title: "An iOS Shortcut",
      steps: [
        "Create a key named \u201cShortcuts\u201d.",
        "The shortcut POSTs the clipboard URL to /api/v1/inbox with the key.",
      ],
    },
    stage: "in",
    page: "/settings/api-keys",
    related: ["agent", "inbox"],
  },
  {
    id: "mapping",
    title: "Mapping",
    tagline: "A small expression that reshapes data from one form into another.",
    what: "Mappings are JSONata expressions. Destinations map your record into an app's input, imports map rows onto fields, exports map records into columns. Every editor shows a live preview.",
    example: {
      title: "Sending a book to a to-do app",
      steps: [
        'Input: { record: { title: "Piranesi", data: { author: "Susanna Clarke" } } }.',
        'Mapping: { "content": "Read " & record.title & " by " & record.data.author }.',
        'Output: { "content": "Read Piranesi by Susanna Clarke" }.',
      ],
    },
    stage: "out",
    related: ["destination", "import", "export"],
  },
];

export const HELP: Record<HelpId, HelpTopic> = Object.fromEntries(
  TOPICS.map((t) => [t.id, t]),
) as Record<HelpId, HelpTopic>;

export const HELP_TOPICS: readonly HelpTopic[] = TOPICS;
