import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const API = "https://api.flow.team";
const KEY = process.env.FLOW_API_KEY ?? "";
const LIMIT = 20000;

const READ = { readOnlyHint: true, destructiveHint: false };
const DESTRUCTIVE = { destructiveHint: true };

const S = (description) => ({ type: "string", ...(description === undefined ? {} : { description }) });
const OBJ = (properties, required = []) => ({
  type: "object",
  properties,
  ...(required.length === 0 ? {} : { required }),
});

const TOOLS = [
  {
    name: "flow_api_request",
    description:
      "Call Flow OpenAPI (User API) directly with the stored x-flow-api-key. Use for endpoints the named flow_* tools do not cover. Example: method GET, path /user/employees/me.",
    inputSchema: OBJ(
      {
        method: S("GET, POST, PATCH, PUT or DELETE; default GET"),
        path: S("Path starting with /, e.g. /user/employees/me"),
        query: { type: "object", additionalProperties: { type: "string" } },
        body: {},
      },
      ["path"],
    ),
  },
  {
    name: "flow_search",
    description:
      "Search across Flow posts/tasks, projects, wiki, drive files (name and content) and employees by keyword.",
    annotations: READ,
    inputSchema: OBJ({
      searchWord: S("Search keyword"),
      startDateTime: S("YYYYMMDDHHmmss"),
      endDateTime: S("YYYYMMDDHHmmss"),
      projectIds: S("Comma separated project IDs"),
      registerIds: S("Comma separated author IDs"),
      workerIds: S("Comma separated assignee IDs"),
      participantIds: S("Comma separated participant IDs"),
      templateTypes: S("Comma separated template type codes"),
      limit: S("Result count per section, default 10-20"),
      cursor: S("Wiki next cursor"),
    }, ["searchWord"]),
  },
  {
    name: "flow_find_projects",
    description: "List projects I take part in, or search projects by name when searchWord is given.",
    annotations: READ,
    inputSchema: OBJ({ cursor: S("0-based page cursor"), searchWord: S("Project title keyword") }),
  },
  {
    name: "flow_create_project",
    description: "Create a new Flow project (board).",
    inputSchema: OBJ({ title: S("Project title"), description: S("Project description"), defaultTab: S("Home tab: feed, board, ...") }, ["title"]),
  },
  {
    name: "flow_create_column",
    description: "Add a custom column to a project board (TEXT, NUMBER, CHECKBOX, DATE, OPTION, USER, ...).",
    inputSchema: OBJ(
      {
        projectId: S("Project ID"),
        columnName: S("Column name"),
        columnType: S("Column type, e.g. TEXT"),
        columnDescription: S("Column description"),
        defaultColumnYn: S("Y or N"),
        defaultColumnType: S("Default column type"),
        multiOptionYn: S("Y or N"),
        orderNum: S("Sort order"),
      },
      ["projectId", "columnName", "columnType"],
    ),
  },
  {
    name: "flow_update_column",
    description: "Rename or change a project custom column.",
    inputSchema: OBJ(
      {
        projectId: S("Project ID"),
        columnId: S("Column ID"),
        columnName: S("New column name"),
        columnType: S("Column type, e.g. TEXT"),
        columnDescription: S("New description"),
      },
      ["projectId", "columnId", "columnName", "columnType"],
    ),
  },
  {
    name: "flow_get_project",
    description: "Get one Flow project with participants, columns and status options.",
    annotations: READ,
    inputSchema: OBJ({ projectId: S("Project ID") }, ["projectId"]),
  },
  {
    name: "flow_add_project_participants",
    description: "Add members to a Flow project by user ID (email).",
    inputSchema: OBJ(
      {
        projectId: S("Project ID"),
        participantIds: { type: "array", items: { type: "string" }, description: "User IDs (emails) to add" },
      },
      ["projectId", "participantIds"],
    ),
  },
  {
    name: "flow_create_tasks",
    description:
      "Create one or more tasks in a Flow project. Each task needs title and contents; optional: status (request|progress|feedback|complete|hold), priority, startDate/endDate (YYYYMMDD), workers (IDs), customColumns [{columnId,value}], or parentTaskId for a subtask.",
    inputSchema: OBJ(
      {
        projectId: S("Project ID"),
        tasks: {
          type: "array",
          description: "Tasks to create",
          items: {
            type: "object",
            properties: {
              title: S(),
              contents: S(),
              status: S("Task status, e.g. request"),
              priority: S("low, normal, high"),
              startDate: S("YYYYMMDD"),
              endDate: S("YYYYMMDD"),
              workers: { type: "array", items: {} },
              customColumns: { type: "array", items: { type: "object" } },
              parentTaskId: S("Parent task ID to create a subtask"),
              progress: S("Progress percent"),
              viewPermission: S("all or admin"),
            },
            required: ["title", "contents"],
          },
        },
        title: S("Single task title (alternative to tasks)"),
        contents: S("Single task contents"),
        status: S("Single task status"),
        priority: S("Single task priority"),
        startDate: S("Single task start date"),
        endDate: S("Single task end date"),
        workers: { type: "array", items: {} },
        customColumns: { type: "array", items: { type: "object" } },
        parentTaskId: S("Parent task ID"),
        viewPermission: S(),
      },
      ["projectId"],
    ),
  },
  {
    name: "flow_query_tasks",
    description: "Query tasks in a Flow project (filter by searchWord, parent task, updatedSince, or column filters).",
    annotations: READ,
    inputSchema: OBJ(
      {
        projectId: S("Project ID"),
        cursor: S("0-based page cursor"),
        pageSize: S("Page size, default 50"),
        searchWord: S("Task keyword"),
        upTaskId: S("Parent task ID"),
        mode: S("TREE or FLAT"),
        treeModeYn: S("Y or N"),
        filterRecords: { description: "Array or JSON string: [{COLUMN_SRNO, OPERATOR_TYPE, FILTER_DATA}]" },
        updatedSince: S("YYYYMMDDHHmmss"),
      },
      ["projectId"],
    ),
  },
  {
    name: "flow_update_task",
    description:
      "Update a task's status (request|progress|feedback|complete|hold, or optionSrno for a custom status column), priority, workers, start/end date, and custom column values in one call.",
    inputSchema: OBJ(
      {
        projectId: S("Project ID"),
        taskId: S("Task ID"),
        status: S("Task status, e.g. done"),
        optionSrno: S("Status option number for custom status column"),
        priority: S("low, normal, high"),
        workers: { type: "array", items: {} },
        startDate: S("YYYYMMDD"),
        endDate: S("YYYYMMDD"),
        customColumns: { type: "array", items: { type: "object", description: "{columnId, value}" } },
      },
      ["projectId", "taskId"],
    ),
  },
  {
    name: "flow_create_post",
    description: "Create a post or announcement in a Flow project. files/imageFiles take [{fileName, fileContents(base64)}].",
    inputSchema: OBJ(
      {
        projectId: S("Project ID"),
        title: S("Post title"),
        contents: S("Post body"),
        files: { type: "array", items: { type: "object" } },
        imageFiles: { type: "array", items: { type: "object" } },
        viewPermission: S("all or admin"),
      },
      ["projectId", "title", "contents"],
    ),
  },
  {
    name: "flow_create_comment",
    description: "Add a comment or reply to a post/task. files/imageFiles take [{fileName, fileContents(base64)}].",
    inputSchema: OBJ(
      {
        postId: S("Post or task ID"),
        contents: S("Comment text"),
        commentId: S("Parent comment ID to post a reply"),
        files: { type: "array", items: { type: "object" } },
        imageFiles: { type: "array", items: { type: "object" } },
      },
      ["postId", "contents"],
    ),
  },
  {
    name: "flow_list_comments",
    description: "List comments on a post/task (replyYn=Y includes up to 10 replies), or replies of one comment when commentId is given.",
    annotations: READ,
    inputSchema: OBJ(
      {
        postId: S("Post or task ID"),
        commentId: S("Parent comment ID to list its replies"),
        cursor: S("Page cursor"),
        size: S("Page size 1-100"),
        replyYn: S("Y or N"),
      },
      ["postId"],
    ),
  },
  {
    name: "flow_create_todo",
    description: "Create a checklist (to-do list) post in a Flow project.",
    inputSchema: OBJ(
      {
        projectId: S("Project ID"),
        title: S("Checklist title"),
        todoList: { type: "array", items: { type: "object", description: "{contents, endDate?}" } },
        viewPermission: S("all or admin"),
      },
      ["projectId", "title", "todoList"],
    ),
  },
  {
    name: "flow_list_project_items",
    description: "List posts, tasks and other items in a Flow project.",
    annotations: READ,
    inputSchema: OBJ(
      {
        projectId: S("Project ID"),
        cursor: S("0-based page index"),
        pageSize: S("Default 20, max 100"),
        postId: S("Anchor post ID"),
        templateTypes: S("Comma separated template types, e.g. TASK,POST"),
      },
      ["projectId"],
    ),
  },
  {
    name: "flow_create_schedule",
    description: "Create a schedule post in a Flow project. startDateTime/endDateTime are YYYYMMDDHHmmss.",
    inputSchema: OBJ(
      {
        projectId: S("Project ID"),
        title: S("Schedule title"),
        isAllDay: { type: "boolean" },
        startDateTime: S("YYYYMMDDHHmmss"),
        endDateTime: S("YYYYMMDDHHmmss"),
        memo: S("Memo"),
        attendance: { type: "array", items: { type: "object", description: "{attendanceId: user email}" } },
        viewPermission: S("all or admin"),
      },
      ["projectId", "title", "startDateTime", "endDateTime"],
    ),
  },
  {
    name: "flow_get_post",
    description: "Read one Flow post or task by postId.",
    annotations: READ,
    inputSchema: OBJ({ postId: S("Post or task ID") }, ["postId"]),
  },
  {
    name: "flow_find_wiki",
    description: "Browse the wiki tree or search wiki documents by keyword.",
    annotations: READ,
    inputSchema: OBJ({
      searchWord: S("Wiki search keyword"),
      targetId: S("Folder ID or encoded doc ID to list children"),
      limit: S("Search page size 1-100"),
      cursor: S("Next page cursor from previous response"),
    }),
  },
  {
    name: "flow_get_wiki_document",
    description: "Read a wiki document by docId.",
    annotations: READ,
    inputSchema: OBJ({ docId: S("Encoded wiki document ID") }, ["docId"]),
  },
  {
    name: "flow_create_wiki_document",
    description: "Create a wiki document.",
    inputSchema: OBJ(
      {
        folderType: S("PUBLIC or PRIVATE"),
        title: S("Document title"),
        parentId: S("Parent folder ID or encoded doc ID"),
        contentJson: { description: "Tiptap/ProseMirror JSON object or string" },
      },
      ["folderType"],
    ),
  },
  {
    name: "flow_update_wiki",
    description: "Update a wiki document title and/or body. contentJson is the Tiptap/ProseMirror JSON.",
    inputSchema: OBJ(
      {
        docId: S("Encoded wiki document ID"),
        title: S("New title"),
        contentJson: { description: "Tiptap/ProseMirror JSON object or string" },
      },
      ["docId"],
    ),
  },
  {
    name: "flow_find_events",
    description: "Find calendar events by ID, by name in a period, or list events in a period. Times are YYYYMMDDHHmmss.",
    annotations: READ,
    inputSchema: OBJ({
      eventSrno: S("Event ID for one event detail"),
      searchWord: S("Event title keyword"),
      startDateTime: S("Period start YYYYMMDDHHmmss"),
      endDateTime: S("Period end YYYYMMDDHHmmss"),
      cursor: S("Page cursor"),
      pageSize: S("Page size"),
    }),
  },
  {
    name: "flow_list_calendars",
    description: "List my calendars and default calendar, or search subscribable calendars by searchWord.",
    annotations: READ,
    inputSchema: OBJ({ searchWord: S("Calendar search keyword"), cursor: S(), pageSize: S() }),
  },
  {
    name: "flow_create_event",
    description:
      "Create a calendar event. calendarSrno defaults to my default calendar. Times are YYYYMMDDHHmmss (KST GMT+09:00).",
    inputSchema: OBJ(
      {
        calendarSrno: S("Calendar ID; defaults to default calendar"),
        eventName: S("Event title"),
        eventBody: S("Event body"),
        allDayYn: S("Y or N"),
        gmtTime: S("Defaults to GMT+09:00"),
        publicYn: S("Y or N, default Y"),
        publicNameYn: S("Y or N, default Y"),
        eventStartTimestamp: S("Start YYYYMMDDHHmmss"),
        eventFinishTimestamp: S("End YYYYMMDDHHmmss"),
        location: S(),
        locationCoordinates: S(),
        locationUrl: S(),
        eventColor: S("RRGGBB"),
        sendAttendanceAlarmYn: S("Y or N"),
        attendances: { type: "array", items: { type: "object", description: "{attendanceType:ID, attendanceInfo:email, attendanceName?}" } },
        notifications: { type: "array", items: { type: "object", description: "{notificationType:ALARM, notificationTime:minutes}" } },
        repeatEvents: { type: "array", items: { type: "object" } },
        attachments: { type: "array", items: { type: "object" } },
      },
      ["eventName", "eventStartTimestamp", "eventFinishTimestamp"],
    ),
  },
  {
    name: "flow_update_event",
    description: "Update a calendar event; only given fields change, others are kept from the existing event.",
    inputSchema: OBJ(
      {
        eventSrno: S("Event ID"),
        eventName: S(),
        eventBody: S(),
        allDayYn: S("Y or N"),
        gmtTime: S(),
        publicYn: S(),
        publicNameYn: S(),
        eventStartTimestamp: S(),
        eventFinishTimestamp: S(),
        location: S(),
        locationCoordinates: S(),
        locationUrl: S(),
        eventColor: S(),
        sendAttendanceAlarmYn: S(),
        calendarSrno: S(),
        repeatEditOption: S("THIS, FOLLOWING, ALL"),
        repeatInstanceId: S(),
      },
      ["eventSrno"],
    ),
  },
  {
    name: "flow_delete_event",
    description: "Delete a calendar event (choose repeat range with repeatEditOption when it repeats).",
    annotations: DESTRUCTIVE,
    inputSchema: OBJ(
      { eventSrno: S("Event ID"), repeatEditOption: S("THIS, FOLLOWING, ALL"), repeatInstanceId: S() },
      ["eventSrno"],
    ),
  },
  {
    name: "flow_find_employees",
    description: "Find employees: all, by search filters, or one by userId. Also aliases: flow_get_my_profile for me.",
    annotations: READ,
    inputSchema: OBJ({
      userId: S("Employee user ID (email) for one employee"),
      searchWord: S("Name or keyword"),
      divisionCode: S("Division code"),
      keyword: S("Typed keyword, e.g. user_nm:홍길동 dvsn_nm:개발"),
      projectId: S("Employees participating in this project"),
      roomId: S("Employees in this chat room"),
      groupCode: S(),
      employeeType: S(),
      cursor: S(),
      pageSize: S(),
    }),
  },
  {
    name: "flow_list_divisions",
    description: "List the organization divisions (departments).",
    annotations: READ,
    inputSchema: OBJ({}),
  },
  {
    name: "flow_get_my_profile",
    description: "Get my own Flow profile (name, division, responsibility).",
    annotations: READ,
    inputSchema: OBJ({}),
  },
  {
    name: "flow_find_alarms",
    description: "List my Flow alarms. filters: MENTION, REGISTRANT, WORKER; readYn: Y or N.",
    annotations: READ,
    inputSchema: OBJ({ filters: S(), readYn: S(), cursor: S(), size: S() }),
  },
  {
    name: "flow_mark_alarm_read",
    description: "Mark one alarm read (alarmId) or all alarms read (all=true, optional projectId).",
    inputSchema: OBJ({ alarmId: S(), all: { type: "boolean" }, projectId: S() }),
  },
  {
    name: "flow_collect_project_chain",
    description: "Collect a project's recent items and their comments for a quick activity summary.",
    annotations: READ,
    inputSchema: OBJ({ projectId: S("Project ID"), pageSize: S("Items to fetch, default 20") }, ["projectId"]),
  },
  {
    name: "flow_collect_dept_chain",
    description: "Collect activity (posts/tasks) of all members in a division during a period.",
    annotations: READ,
    inputSchema: OBJ({
      divisionCode: S("Division code; defaults to my division"),
      userId: S("Single user instead of a division"),
      startDateTime: S("YYYYMMDDHHmmss; default 7 days ago"),
      endDateTime: S("YYYYMMDDHHmmss; default now"),
      size: S("Result count, default 30"),
    }),
  },
  {
    name: "flow_get_my_worklist",
    description: "Show tasks assigned to me and unread mentions (my current worklist).",
    annotations: READ,
    inputSchema: OBJ({ size: S("Task count, default 30") }),
  },
  {
    name: "flow_get_my_activity",
    description: "Show what I did during a period (posts/tasks I authored).",
    annotations: READ,
    inputSchema: OBJ(
      { startDateTime: S("YYYYMMDDHHmmss"), endDateTime: S("YYYYMMDDHHmmss"), size: S("Result count, default 30") },
      ["startDateTime", "endDateTime"],
    ),
  },
  {
    name: "flow_get_team_standup",
    description: "Collect tasks of my division members for a period (today by default) for a standup view.",
    annotations: READ,
    inputSchema: OBJ({
      divisionCode: S("Division code; defaults to my division"),
      startDateTime: S("YYYYMMDDHHmmss; default today 00:00"),
      endDateTime: S("YYYYMMDDHHmmss; default now"),
      size: S("Result count, default 50"),
    }),
  },
  {
    name: "flow_find_chat_rooms",
    description: "List or search my Flow chat rooms. Only one of roomId, projectId, userName, searchWord can be set.",
    annotations: READ,
    inputSchema: OBJ({
      cursor: S("0-based page cursor"),
      size: S("1-100, default 20"),
      roomId: S(),
      projectId: S(),
      userName: S("1:1 chat partner name"),
      searchWord: S("Room or participant name"),
    }),
  },
  {
    name: "flow_read_chat_messages",
    description: "Read messages of a Flow chat room, newest first (file links omitted).",
    annotations: READ,
    inputSchema: OBJ(
      { roomId: S("Chat room ID"), cursor: S("lastCursor from previous page"), size: S("1-100, default 20") },
      ["roomId"],
    ),
  },
  {
    name: "flow_search_chat_messages",
    description: "Search message contents inside one Flow chat room by searchWord.",
    annotations: READ,
    inputSchema: OBJ(
      { roomId: S("Chat room ID"), searchWord: S("Keyword"), cursor: S(), size: S() },
      ["roomId", "searchWord"],
    ),
  },
  {
    name: "send_flow_chat_message",
    description:
      "Send a Flow chat message to a room (roomId) or a person (receiverId, 1:1). This posts to real people, so confirm who and what first.",
    inputSchema: OBJ(
      { roomId: S("Chat room ID"), receiverId: S("User ID (email) for a 1:1 message"), contents: S("Message text") },
      ["contents"],
    ),
  },
  {
    name: "flow_get_attachments",
    description: "List attachments (id, name, size) of a post/comment thread or of a chat message.",
    annotations: READ,
    inputSchema: OBJ({
      postId: S("Post or task ID to list attachments from the post and its comments"),
      roomId: S("Chat room ID"),
      messageId: S("Chat message ID to fetch one message's attachments"),
      includeComments: { type: "boolean", description: "Default true with postId" },
    }),
  },
  {
    name: "flow_upload_attachment",
    description:
      "Upload a file (base64) to Flow Drive via presigned upload and return the finalized file metadata. Use for files that will be attached via file IDs.",
    inputSchema: OBJ(
      {
        name: S("File name"),
        mimeType: S("MIME type, e.g. application/pdf"),
        contentBase64: S("File content as base64"),
        folderId: S("Target drive folder ID (optional)"),
        sizeBytes: { type: "number" },
      },
      ["name", "mimeType", "contentBase64"],
    ),
  },
  {
    name: "flow_save_attachment",
    description:
      "Download an attachment from a post/comment/chat message and save it to savePath (on the server) or return its text/base64 when small.",
    inputSchema: OBJ(
      {
        postId: S("Post or task ID"),
        commentId: S("Comment ID (replies of that comment)"),
        roomId: S("Chat room ID"),
        messageId: S("Chat message ID"),
        attachId: S("Attachment ID from flow_get_attachments"),
        savePath: S("Absolute path to write the file, e.g. /path/to/file.pdf"),
      },
      ["attachId"],
    ),
  },
];

function stripUrls(value) {
  if (Array.isArray(value)) return value.map(stripUrls);
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/url$/i.test(k) || k === "uploadToken") continue;
      out[k] = stripUrls(v);
    }
    return out;
  }
  return value;
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function queryString(query) {
  const params = new URLSearchParams();
  if (query && typeof query === "object") {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      params.set(k, typeof v === "string" ? v : JSON.stringify(v));
    }
  }
  const s = params.toString();
  return s === "" ? "" : `?${s}`;
}

async function api(method, path, query, body) {
  if (!KEY) throw new Error("FLOW_API_KEY is empty");
  if (!String(path).startsWith("/")) throw new Error("path must start with /");
  const url = API + path + queryString(query);
  const headers = { "x-flow-api-key": KEY, accept: "application/json" };
  const init = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text === "" ? null : JSON.parse(text);
  } catch {
    parsed = null;
  }
  return { ok: res.ok, status: res.status, statusText: res.statusText, text, parsed };
}

function clip(text) {
  return text.length > LIMIT ? `${text.slice(0, LIMIT)}\n…(truncated)` : text;
}

function showApi(result) {
  const body = result.parsed ?? result.text;
  const text = typeof body === "string" ? body : JSON.stringify(stripUrls(body), null, 1);
  return {
    content: [{ type: "text", text: `${result.status} ${result.statusText}\n${clip(text)}` }],
    isError: !result.ok,
  };
}

function show(value) {
  const body = stripUrls(value);
  const text = typeof body === "string" ? body : JSON.stringify(body, null, 1);
  return { content: [{ type: "text", text: clip(text) }], isError: false };
}

function fail(error) {
  return { content: [{ type: "text", text: `request failed: ${String(error)}` }], isError: true };
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) {
    const v = obj?.[k];
    if (v !== undefined && v !== null && v !== "") out[k] = v;
  }
  return out;
}

function enc(value) {
  return encodeURIComponent(String(value));
}

function dataOf(result) {
  return result?.parsed?.response?.data ?? result?.parsed?.data ?? result?.parsed ?? null;
}

function part(result) {
  if (result.parsed !== null) {
    const ok = result.ok && result.parsed?.response?.success !== false;
    if (ok) return { ok: true, data: stripUrls(dataOf(result)) };
    return {
      ok: false,
      status: result.status,
      error: stripUrls(result.parsed?.response?.error ?? result.parsed?.error ?? result.text.slice(0, 400)),
    };
  }
  if (result.ok) return { ok: true, data: result.text };
  return { ok: false, status: result.status, error: result.text.slice(0, 400) };
}

async function safeData(method, path, query, body) {
  try {
    const r = await api(method, path, query, body);
    if (!r.ok || r.parsed?.response?.success === false) {
      return { error: `${r.status} ${r.parsed?.response?.error?.message ?? r.text.slice(0, 200)}` };
    }
    return dataOf(r);
  } catch (e) {
    return { error: String(e) };
  }
}

function kstStamp(ms) {
  return new Date(ms + 9 * 3600 * 1000).toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

function normalizeWorkers(value) {
  if (!Array.isArray(value)) return value;
  return value.map((w) => (typeof w === "string" ? { workerId: w } : w));
}

function userIdOf(emp) {
  return emp?.userId ?? emp?.userID ?? emp?.id ?? emp?.email ?? null;
}

function employeeList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.employees)) return data.employees;
  if (Array.isArray(data?.users)) return data.users;
  if (Array.isArray(data?.list)) return data.list;
  if (Array.isArray(data?.items)) return data.items;
  return [];
}

function findAttachment(root, attachId) {
  let url = null;
  let meta = null;
  const walk = (v) => {
    if (url !== null || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    const id = v.attachId ?? v.atchSrno ?? v.fileId;
    if (id !== undefined && id !== null && String(id) === String(attachId)) {
      url = v.attachUrl ?? v.fileDownUrl ?? v.downloadUrl ?? v.url ?? null;
      meta = v;
    }
    for (const val of Object.values(v)) walk(val);
  };
  walk(root);
  return { url, meta };
}

function collectAttachments(root) {
  const out = [];
  const seen = new Set();
  const walk = (v) => {
    if (v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (v.attachId !== undefined || v.atchSrno !== undefined) {
      const a = pick(v, [
        "attachId",
        "atchSrno",
        "fileName",
        "fileNm",
        "fileSize",
        "sizeBytes",
        "attachType",
        "type",
        "mimeType",
        "registerName",
        "registeredDateTime",
      ]);
      const key = JSON.stringify(a);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(a);
      }
    }
    for (const val of Object.values(v)) walk(val);
  };
  walk(root);
  return out;
}

async function defaultCalendarSrno() {
  const r = await api("GET", "/user/calendars/default");
  const d = dataOf(r);
  const direct =
    d?.calendarSrno ??
    d?.defaultCalendarSrno ??
    d?.calendar?.calendarSrno ??
    d?.calendar?.srno ??
    d?.srno ??
    d?.calendarId;
  if (direct !== undefined && direct !== null) return String(direct);
  let found = null;
  const walk = (v) => {
    if (found !== null || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    for (const [k, val] of Object.entries(v)) {
      if (found !== null) return;
      if (/srno|calendarId/i.test(k) && (typeof val === "string" || typeof val === "number")) {
        found = String(val);
        return;
      }
      walk(val);
    }
  };
  walk(d);
  if (found === null) throw new Error(`could not find default calendar id: ${r.text.slice(0, 200)}`);
  return found;
}

function nameKey(value) {
  return String(value ?? "")
    .replace(/^[0-9]+/, "")
    .replace(/\s*\(.*$/, "")
    .trim();
}

async function listProjects() {
  const out = [];
  let cursor;
  for (let i = 0; i < 5; i += 1) {
    const r = await api("GET", "/user/projects", cursor === undefined ? {} : { cursor });
    if (!r.ok) break;
    const d = dataOf(r);
    const arr = d?.projects ?? [];
    for (const p of arr) out.push(p);
    if (d?.hasNext !== true || d?.lastCursor === undefined || d?.lastCursor === null || d?.lastCursor === cursor) break;
    cursor = d.lastCursor;
  }
  return out;
}

function compactPost(item, projectTitle) {
  const content = String(item?.content ?? "").replace(/\s+/g, " ").slice(0, 160);
  return {
    ...pick(item, ["postId", "projectId", "templateType", "title", "registerName", "registeredDateTime", "remarkCount"]),
    projectTitle: item?.projectTitle || projectTitle || "",
    ...(content === "" ? {} : { content }),
  };
}

async function scanProjectPosts(projects, { start, end, maxPages = 2 } = {}) {
  const results = [];
  await Promise.all(
    projects.map(async (project) => {
      let cursor;
      for (let page = 0; page < maxPages; page += 1) {
        const r = await api(
          "GET",
          `/user/posts/projects/${enc(project.projectId)}`,
          { pageSize: "100", ...(cursor === undefined ? {} : { cursor }) },
        );
        if (!r.ok) return;
        const d = dataOf(r);
        const items = d?.posts ?? [];
        let older = false;
        for (const item of items) {
          const t = String(item?.registeredDateTime ?? "");
          if (start !== undefined && t < start) older = true;
          if ((start === undefined || t >= start) && (end === undefined || t <= end)) {
            results.push(compactPost(item, project.title));
          }
        }
        if (d?.hasNext !== true || (start !== undefined && older)) break;
        if (d?.lastCursor === undefined || d?.lastCursor === null || d?.lastCursor === cursor) break;
        cursor = d.lastCursor;
      }
    }),
  );
  results.sort((a, b) => String(b.registeredDateTime ?? "").localeCompare(String(a.registeredDateTime ?? "")));
  return results;
}

function columnData(column) {
  return Array.isArray(column?.columnData) ? column.columnData : [];
}

function compactTask(task) {
  const cols = Array.isArray(task?.columns) ? task.columns : [];
  const byDefault = (type) => cols.find((c) => c?.defaultColumnType === type);
  const title =
    columnData(byDefault("TASK_NM"))[0]?.customColumnData ?? task?.upTaskName ?? "";
  const statusCol = cols.find((c) => c?.columnType === "STATUS" || c?.columnType === "STTS");
  const status =
    statusCol?.columnData?.[0]?.optionName || statusCol?.columnData?.[0]?.customColumnData || "";
  const endDate = columnData(byDefault("END_DT"))[0]?.customColumnData ?? "";
  const startDate = columnData(byDefault("START_DT"))[0]?.customColumnData ?? "";
  const priority =
    columnData(byDefault("PRIORITY"))[0]?.optionName ?? columnData(byDefault("PRIORITY"))[0]?.customColumnData ?? "";
  const progress = columnData(cols.find((c) => c?.columnType === "PROGRESS"))[0]?.customColumnData ?? "";
  const workerCols = cols.filter((c) => {
    if (c?.columnType !== "USER") return false;
    const kind = String(c?.defaultColumnType ?? "");
    return /WORK|ASSIGN|WRK/i.test(kind);
  });
  const workers = [];
  for (const col of workerCols) {
    for (const d of columnData(col)) {
      if (d?.customColumnData !== undefined && d?.customColumnData !== "") {
        workers.push({ userId: String(d.customColumnData), name: d.userName ?? "" });
      }
    }
  }
  return {
    taskId: task?.taskId,
    postId: task?.postId,
    projectId: task?.projectId,
    projectTitle: task?.projectTitle ?? "",
    upTaskId: task?.upTaskId,
    title: String(title),
    status: String(status),
    ...(priority === "" ? {} : { priority: String(priority) }),
    ...(startDate === "" ? {} : { startDate: String(startDate) }),
    ...(endDate === "" ? {} : { endDate: String(endDate) }),
    ...(progress === "" ? {} : { progress: String(progress) }),
    workers,
  };
}

async function scanProjectTasks(projects, { maxPages = 1 } = {}) {
  const results = [];
  await Promise.all(
    projects.map(async (project) => {
      let cursor;
      for (let page = 0; page < maxPages; page += 1) {
        const r = await api(
          "GET",
          `/user/posts/projects/${enc(project.projectId)}/tasks/filter`,
          { pageSize: "100", ...(cursor === undefined ? {} : { cursor }) },
        );
        if (!r.ok) return;
        const d = dataOf(r);
        const tasks = d?.tasks ?? [];
        for (const task of tasks) {
          const compact = compactTask({ ...task, projectTitle: task?.projectTitle || project.title });
          if (compact.projectTitle === "") compact.projectTitle = project.title ?? "";
          results.push(compact);
        }
        if (d?.hasNext !== true) break;
        if (d?.lastCursor === undefined || d?.lastCursor === null || d?.lastCursor === cursor) break;
        cursor = d.lastCursor;
      }
    }),
  );
  return results;
}

const TASK_KEYS = [
  "title",
  "contents",
  "status",
  "priority",
  "startDate",
  "endDate",
  "workers",
  "files",
  "imageFiles",
  "viewPermission",
  "customColumns",
  "botId",
];

const EVENT_KEYS = [
  "calendarSrno",
  "eventName",
  "eventBody",
  "allDayYn",
  "gmtTime",
  "publicYn",
  "publicNameYn",
  "eventStartTimestamp",
  "eventFinishTimestamp",
  "location",
  "locationCoordinates",
  "locationUrl",
  "eventColor",
  "sendAttendanceAlarmYn",
  "attendances",
  "notifications",
  "repeatEvents",
  "attachments",
  "repeatEditOption",
  "repeatInstanceId",
  "addAttendances",
  "deleteAttendances",
  "orgAttendances",
  "addNotifications",
  "updateNotifications",
  "deleteNotifications",
  "addAttachments",
  "deleteAttachments",
];

async function callTool(name, args) {
  if (!KEY) return { content: [{ type: "text", text: "FLOW_API_KEY is empty" }], isError: true };
  try {
    switch (name) {
      case "flow_api_request": {
        const method = String(args.method ?? "GET").toUpperCase();
        return showApi(await api(method, String(args.path ?? ""), args.query, args.body));
      }
      case "flow_search": {
        const base = pick(args, [
          "searchWord",
          "startDateTime",
          "endDateTime",
          "projectIds",
          "registerIds",
          "workerIds",
          "participantIds",
          "templateTypes",
        ]);
        if (args.limit !== undefined) base.size = args.limit;
        const [posts, projects, wiki, drive, employees] = await Promise.all([
          safeData("GET", "/user/search/posts", base),
          safeData(
            "GET",
            "/user/search/projects",
            pick(args, ["searchWord", "startDateTime", "endDateTime", "participantIds"]) ,
          ),
          safeData("GET", "/user/wiki/search", pick(args, ["searchWord", "limit", "cursor"])),
          safeData("GET", "/user/drive/files/search", {
            searchWord: args.searchWord,
            scope: args.scope ?? "all",
            ...(args.limit === undefined ? {} : { limit: args.limit }),
          }),
          safeData("GET", "/user/search/employees", pick(args, ["searchWord"])),
        ]);
        return show({ searchWord: args.searchWord, posts, projects, wiki, drive, employees });
      }
      case "flow_find_projects": {
        if (args.searchWord !== undefined) {
          return showApi(
            await api("GET", "/user/search/projects", {
              searchWord: args.searchWord,
              ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
            }),
          );
        }
        return showApi(await api("GET", "/user/projects", pick(args, ["cursor"])));
      }
      case "flow_create_project": {
        return showApi(await api("POST", "/user/projects", undefined, pick(args, ["title", "description", "defaultTab", "postPermission", "commentPermission"])));
      }
      case "flow_create_column": {
        const projectId = enc(args.projectId);
        const body = pick(args, [
          "columnType",
          "columnName",
          "columnDescription",
          "defaultColumnYn",
          "defaultColumnType",
          "multiOptionYn",
          "orderNum",
        ]);
        return showApi(await api("POST", `/user/projects/${projectId}/task-columns`, undefined, body));
      }
      case "flow_update_column": {
        const projectId = enc(args.projectId);
        const columnId = enc(args.columnId);
        const body = pick(args, ["columnType", "columnName", "columnDescription"]);
        return showApi(await api("PATCH", `/user/projects/${projectId}/task-columns/${columnId}`, undefined, body));
      }
      case "flow_get_project": {
        const base = `/user/projects/${enc(args.projectId)}`;
        const [project, participants, columns, statusColumns] = await Promise.all([
          api("GET", base),
          api("GET", `${base}/participants`),
          api("GET", `${base}/columns`),
          api("GET", `${base}/columns/status`),
        ]);
        if (!project.ok) return showApi(project);
        return show({
          project: dataOf(project),
          participants: participants.ok ? dataOf(participants) : part(participants),
          columns: columns.ok ? dataOf(columns) : part(columns),
          statusColumns: statusColumns.ok ? dataOf(statusColumns) : part(statusColumns),
        });
      }
      case "flow_add_project_participants": {
        const ids = Array.isArray(args.participantIds) ? args.participantIds.map(String) : [];
        if (ids.length === 0) return { content: [{ type: "text", text: "participantIds is required" }], isError: true };
        return showApi(
          await api("POST", `/user/projects/${enc(args.projectId)}/participants`, undefined, {
            participants: ids.map((participantId) => ({ participantId })),
          }),
        );
      }
      case "flow_create_tasks": {
        const projectId = enc(args.projectId);
        let tasks = Array.isArray(args.tasks) ? args.tasks : [];
        if (tasks.length === 0 && args.title !== undefined) {
          tasks = [pick(args, [...TASK_KEYS, "parentTaskId", "progress"])];
        }
        if (tasks.length === 0) return { content: [{ type: "text", text: "tasks or title is required" }], isError: true };
        const results = [];
        for (const task of tasks) {
          const t = { ...task };
          if (t.workers !== undefined) t.workers = normalizeWorkers(t.workers);
          const parentTaskId = t.parentTaskId;
          delete t.parentTaskId;
          if (parentTaskId !== undefined && parentTaskId !== null && parentTaskId !== "") {
            const body = pick(t, ["title", "contents", "status", "priority", "progress", "workers", "files", "imageFiles", "viewPermission"]);
            const r = await api("POST", `/user/posts/projects/${projectId}/tasks/${enc(parentTaskId)}/subtasks`, undefined, body);
            results.push({ parentTaskId: String(parentTaskId), ...part(r) });
          } else {
            const body = pick(t, TASK_KEYS);
            if (body.contents === undefined || body.contents === "") {
              results.push({ title: task.title ?? null, ok: false, error: "contents is required" });
              continue;
            }
            if (body.status === undefined) body.status = "request";
            if (body.workers !== undefined && Array.isArray(body.workers) && body.workers.length === 0) delete body.workers;
            const r = await api("POST", `/user/posts/projects/${projectId}/tasks`, undefined, body);
            results.push({ title: task.title ?? null, ...part(r) });
          }
        }
        const failed = results.some((x) => !x.ok);
        return { content: [{ type: "text", text: clip(JSON.stringify(results, null, 1)) }], isError: failed };
      }
      case "flow_query_tasks": {
        const query = pick(args, ["cursor", "pageSize", "searchWord", "upTaskId", "mode", "treeModeYn", "filterRecords", "updatedSince"]);
        return showApi(await api("GET", `/user/posts/projects/${enc(args.projectId)}/tasks/filter`, query));
      }
      case "flow_update_task": {
        const base = `/user/posts/projects/${enc(args.projectId)}/tasks/${enc(args.taskId)}`;
        const results = [];
        const calls = [];
        if (args.status !== undefined || args.optionSrno !== undefined) {
          calls.push({ part: "status", call: () => api("PATCH", `${base}/status`, undefined, pick(args, ["status", "optionSrno"])) });
        }
        if (args.priority !== undefined) {
          calls.push({ part: "priority", call: () => api("PATCH", `${base}/priority`, undefined, { priority: args.priority }) });
        }
        if (args.workers !== undefined) {
          calls.push({ part: "workers", call: () => api("PATCH", `${base}/worker`, undefined, { workers: normalizeWorkers(args.workers) }) });
        }
        if (args.startDate !== undefined) {
          calls.push({ part: "startDate", call: () => api("PATCH", `${base}/start-date`, undefined, { startDate: args.startDate }) });
        }
        if (args.endDate !== undefined) {
          calls.push({ part: "endDate", call: () => api("PATCH", `${base}/end-date`, undefined, { endDate: args.endDate }) });
        }
        if (Array.isArray(args.customColumns)) {
          for (const col of args.customColumns) {
            if (col?.columnId === undefined) continue;
            calls.push({
              part: `column:${col.columnId}`,
              call: () => api("PATCH", `${base}/columns/${enc(col.columnId)}`, undefined, { value: col.value ?? null }),
            });
          }
        }
        if (calls.length === 0) return { content: [{ type: "text", text: "nothing to update" }], isError: true };
        for (const item of calls) {
          const r = await item.call();
          results.push({ part: item.part, ...part(r) });
        }
        const failed = results.some((x) => !x.ok);
        return { content: [{ type: "text", text: clip(JSON.stringify(results, null, 1)) }], isError: failed };
      }
      case "flow_create_post": {
        const body = pick(args, ["title", "contents", "files", "imageFiles", "viewPermission", "botId"]);
        return showApi(await api("POST", `/user/posts/projects/${enc(args.projectId)}`, undefined, body));
      }
      case "flow_create_comment": {
        const body = pick(args, ["contents", "files", "imageFiles"]);
        const path =
          args.commentId !== undefined && args.commentId !== null && args.commentId !== ""
            ? `/user/comments/${enc(args.postId)}/replies/${enc(args.commentId)}`
            : `/user/comments/${enc(args.postId)}`;
        return showApi(await api("POST", path, undefined, body));
      }
      case "flow_list_comments": {
        if (args.commentId !== undefined && args.commentId !== null && args.commentId !== "") {
          return showApi(
            await api("GET", `/user/comments/${enc(args.postId)}/replies/${enc(args.commentId)}`, pick(args, ["cursor", "size"])),
          );
        }
        return showApi(await api("GET", `/user/comments/${enc(args.postId)}`, pick(args, ["cursor", "size", "replyYn"])));
      }
      case "flow_create_todo": {
        const body = pick(args, ["title", "todoList", "viewPermission"]);
        return showApi(await api("POST", `/user/posts/projects/${enc(args.projectId)}/todos`, undefined, body));
      }
      case "flow_list_project_items": {
        const query = pick(args, ["cursor", "pageSize", "postId", "templateTypes"]);
        return showApi(await api("GET", `/user/posts/projects/${enc(args.projectId)}`, query));
      }
      case "flow_create_schedule": {
        const body = pick(args, ["title", "memo", "isAllDay", "startDateTime", "endDateTime", "attendance", "viewPermission"]);
        if (body.isAllDay === undefined) body.isAllDay = false;
        return showApi(await api("POST", `/user/posts/projects/${enc(args.projectId)}/schedules`, undefined, body));
      }
      case "flow_get_post": {
        return showApi(await api("GET", `/user/posts/${enc(args.postId)}`));
      }
      case "flow_find_wiki": {
        if (args.searchWord !== undefined) {
          return showApi(await api("GET", "/user/wiki/search", pick(args, ["searchWord", "limit", "cursor"])));
        }
        if (args.targetId !== undefined && args.targetId !== null && args.targetId !== "") {
          return showApi(await api("GET", `/user/wiki/children/${enc(args.targetId)}`));
        }
        return showApi(await api("GET", "/user/wiki/children"));
      }
      case "flow_get_wiki_document": {
        return showApi(await api("GET", `/user/wiki/document/${enc(args.docId)}`));
      }
      case "flow_create_wiki_document": {
        const body = pick(args, ["folderType", "title", "parentId", "contentJson"]);
        return showApi(await api("POST", "/user/wiki/document", undefined, body));
      }
      case "flow_update_wiki": {
        const base = `/user/wiki/document/${enc(args.docId)}`;
        const results = [];
        if (args.contentJson !== undefined) {
          const r = await api("PATCH", base, undefined, { contentJson: args.contentJson });
          results.push({ part: "content", ...part(r) });
        }
        if (args.title !== undefined) {
          const r = await api("PATCH", `${base}/title`, undefined, { title: args.title });
          results.push({ part: "title", ...part(r) });
        }
        if (results.length === 0) return { content: [{ type: "text", text: "title or contentJson is required" }], isError: true };
        return { content: [{ type: "text", text: clip(JSON.stringify(results, null, 1)) }], isError: results.some((x) => !x.ok) };
      }
      case "flow_find_events": {
        if (args.eventSrno !== undefined && args.eventSrno !== null && args.eventSrno !== "") {
          return showApi(
            await api(
              "GET",
              `/user/calendars/events/${enc(args.eventSrno)}`,
              pick(args, ["eventStartDateTime", "eventFinishDateTime"]),
            ),
          );
        }
        const now = Date.now();
        const start = args.startDateTime ?? kstStamp(now - 30 * 86400 * 1000);
        const end = args.endDateTime ?? kstStamp(now + 30 * 86400 * 1000);
        if (args.searchWord !== undefined) {
          return showApi(
            await api("GET", "/user/search/events", {
              searchWord: args.searchWord,
              startDateTime: start,
              endDateTime: end,
              ...pick(args, ["cursor", "pageSize"]),
            }),
          );
        }
        return showApi(
          await api("GET", "/user/calendars/events", {
            startDateTime: start,
            endDateTime: end,
            ...pick(args, ["cursor", "pageSize"]),
          }),
        );
      }
      case "flow_list_calendars": {
        if (args.searchWord !== undefined) {
          const [subs, def] = await Promise.all([
            api("GET", "/user/calendars/subscribables", pick(args, ["searchWord", "cursor", "pageSize"])),
            api("GET", "/user/calendars/default"),
          ]);
          if (!subs.ok) return showApi(subs);
          return show({ subscribables: dataOf(subs), default: def.ok ? dataOf(def) : part(def) });
        }
        const [cals, def] = await Promise.all([api("GET", "/user/calendars"), api("GET", "/user/calendars/default")]);
        if (!cals.ok) return showApi(cals);
        return show({ calendars: dataOf(cals), default: def.ok ? dataOf(def) : part(def) });
      }
      case "flow_create_event": {
        const body = pick(args, EVENT_KEYS);
        body.calendarSrno = body.calendarSrno ?? (await defaultCalendarSrno());
        body.allDayYn = body.allDayYn ?? (args.allDay === true ? "Y" : "N");
        body.gmtTime = body.gmtTime ?? "GMT+09:00";
        body.publicYn = body.publicYn ?? "Y";
        body.publicNameYn = body.publicNameYn ?? "Y";
        return showApi(await api("POST", "/user/calendars/events", undefined, body));
      }
      case "flow_update_event": {
        const current = await api("GET", `/user/calendars/events/${enc(args.eventSrno)}`);
        if (!current.ok) return showApi(current);
        const existing = dataOf(current)?.event ?? dataOf(current)?.eventDetail ?? dataOf(current) ?? {};
        const copyKeys = [
          "calendarSrno",
          "eventName",
          "eventBody",
          "allDayYn",
          "gmtTime",
          "publicYn",
          "publicNameYn",
          "location",
          "locationCoordinates",
          "locationUrl",
          "eventColor",
          "sendAttendanceAlarmYn",
        ];
        const body = { ...pick(existing, copyKeys), ...pick(args, EVENT_KEYS) };
        if (args.attendances !== undefined && args.addAttendances === undefined) body.addAttendances = args.attendances;
        if (args.notifications !== undefined && args.addNotifications === undefined) body.addNotifications = args.notifications;
        if (args.attachments !== undefined && args.addAttachments === undefined) body.addAttachments = args.attachments;
        delete body.attendances;
        delete body.notifications;
        delete body.attachments;
        delete body.repeatEvents;
        if (args.repeatEvents !== undefined) body.repeatEvents = args.repeatEvents;
        body.eventStartTimestamp =
          args.eventStartTimestamp ?? existing.eventStartTimestamp ?? existing.eventStartDateTime ?? existing.startDateTime;
        body.eventFinishTimestamp =
          args.eventFinishTimestamp ?? existing.eventFinishTimestamp ?? existing.eventFinishDateTime ?? existing.finishDateTime;
        body.allDayYn = args.allDayYn ?? body.allDayYn ?? (args.allDay === true ? "Y" : "N");
        body.gmtTime = body.gmtTime ?? "GMT+09:00";
        body.publicYn = body.publicYn ?? "Y";
        body.publicNameYn = body.publicNameYn ?? "Y";
        if (body.eventStartTimestamp === undefined || body.eventFinishTimestamp === undefined) {
          return fail("existing event has no start/end time; pass eventStartTimestamp and eventFinishTimestamp");
        }
        return showApi(await api("PATCH", `/user/calendars/events/${enc(args.eventSrno)}`, undefined, body));
      }
      case "flow_delete_event": {
        const body = pick(args, ["repeatEditOption", "repeatInstanceId"]);
        return showApi(
          await api("DELETE", `/user/calendars/events/${enc(args.eventSrno)}`, undefined, Object.keys(body).length === 0 ? undefined : body),
        );
      }
      case "flow_find_employees": {
        if (args.userId !== undefined && args.userId !== null && args.userId !== "") {
          return showApi(await api("GET", `/user/employees/${enc(args.userId)}`));
        }
        const filters = pick(args, [
          "searchWord",
          "divisionCode",
          "cursor",
          "pageSize",
          "roomId",
          "keyword",
          "groupCode",
          "employeeType",
          "projectId",
        ]);
        if (Object.keys(filters).length === 0) {
          return showApi(await api("GET", "/user/employees", {}));
        }
        const searchable = ["searchWord", "divisionCode", "cursor", "pageSize", "roomId", "keyword", "groupCode", "employeeType", "projectId"];
        return showApi(await api("GET", "/user/search/employees", pick(args, searchable)));
      }
      case "flow_list_divisions": {
        return showApi(await api("GET", "/user/divisions"));
      }
      case "flow_get_my_profile": {
        return showApi(await api("GET", "/user/employees/me"));
      }
      case "flow_find_alarms": {
        return showApi(await api("GET", "/user/alarms", pick(args, ["filters", "readYn", "cursor", "size"])));
      }
      case "flow_mark_alarm_read": {
        if (args.alarmId !== undefined && args.alarmId !== null && args.alarmId !== "") {
          return showApi(await api("PATCH", "/user/alarms/read", undefined, { alarmId: args.alarmId }));
        }
        if (args.all === true) {
          const body = pick(args, ["projectId"]);
          return showApi(
            await api("PATCH", "/user/alarms/read/all", undefined, Object.keys(body).length === 0 ? {} : body),
          );
        }
        return { content: [{ type: "text", text: "alarmId or all=true is required" }], isError: true };
      }
      case "flow_collect_project_chain": {
        const itemsData = await safeData("GET", `/user/posts/projects/${enc(args.projectId)}`, {
          pageSize: args.pageSize ?? "20",
        });
        const items = itemsData?.posts ?? itemsData?.items ?? [];
        const recent = Array.isArray(items) ? items.slice(0, 6) : [];
        const comments = await Promise.all(
          recent.map(async (item) => {
            const postId = item?.postId;
            if (postId === undefined) return null;
            const data = await safeData("GET", `/user/comments/${enc(postId)}`, { size: "20", replyYn: "Y" });
            return { postId: String(postId), data };
          }),
        );
        return show({
          projectId: args.projectId,
          items: Array.isArray(items) ? items.slice(0, 30) : itemsData,
          comments: comments.filter((x) => x !== null),
        });
      }
      case "flow_collect_dept_chain": {
        const now = Date.now();
        const start = args.startDateTime ?? kstStamp(now - 7 * 86400 * 1000);
        const end = args.endDateTime ?? kstStamp(now);
        let members = [];
        let divisionCode = args.divisionCode;
        if (args.userId !== undefined && args.userId !== null && args.userId !== "") {
          members = [{ userId: args.userId }];
        } else {
          if (divisionCode === undefined || divisionCode === null || divisionCode === "") {
            const me = await safeData("GET", "/user/employees/me");
            const emp = me?.employee ?? me;
            divisionCode = emp?.divisionCode ?? emp?.divisionId ?? undefined;
          }
          const emps = await safeData(
            "GET",
            "/user/search/employees",
            divisionCode === undefined ? { pageSize: "100" } : { divisionCode, pageSize: "100" },
          );
          members = employeeList(emps);
        }
        const keys = new Set(members.map((m) => nameKey(m?.fullname ?? m?.name)).filter((x) => x !== ""));
        const projects = await listProjects();
        const allPosts = await scanProjectPosts(projects, { start, end, maxPages: 2 });
        const posts = allPosts.filter((p) => keys.has(nameKey(p.registerName))).slice(0, Number(args.size ?? 30));
        return show({
          divisionCode: divisionCode ?? null,
          period: { startDateTime: start, endDateTime: end },
          members: members.map((m) => pick(m, ["userId", "fullname", "name", "divisionName", "responsibility"])),
          posts,
        });
      }
      case "flow_get_my_worklist": {
        const me = await safeData("GET", "/user/employees/me");
        const emp = me?.employee ?? me;
        const myId = userIdOf(emp);
        if (myId === null) return show({ me, tasks: null, alarms: null, error: "could not determine my userId" });
        const [projects, alarms] = await Promise.all([
          listProjects(),
          safeData("GET", "/user/alarms", { filters: "WORKER,MENTION", readYn: "N", size: "20" }),
        ]);
        const allTasks = await scanProjectTasks(projects, { maxPages: 1 });
        const tasks = allTasks
          .filter((t) => t.workers.some((w) => w.userId === String(myId)))
          .slice(0, Number(args.size ?? 30));
        return show({ me: emp, tasks, unreadAlarms: alarms });
      }
      case "flow_get_my_activity": {
        const me = await safeData("GET", "/user/employees/me");
        const emp = me?.employee ?? me;
        const key = nameKey(emp?.fullname ?? emp?.name);
        const projects = await listProjects();
        const allPosts = await scanProjectPosts(projects, {
          start: args.startDateTime,
          end: args.endDateTime,
          maxPages: 3,
        });
        const posts = (key === "" ? allPosts : allPosts.filter((p) => nameKey(p.registerName) === key)).slice(
          0,
          Number(args.size ?? 30),
        );
        return show({ me: emp, period: { startDateTime: args.startDateTime, endDateTime: args.endDateTime }, posts });
      }
      case "flow_get_team_standup": {
        const now = Date.now();
        const kstNow = new Date(now + 9 * 3600 * 1000);
        const kstMidnight = Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth(), kstNow.getUTCDate()) - 9 * 3600 * 1000;
        const start = args.startDateTime ?? kstStamp(kstMidnight);
        const end = args.endDateTime ?? kstStamp(now);
        let divisionCode = args.divisionCode;
        if (divisionCode === undefined || divisionCode === null || divisionCode === "") {
          const me = await safeData("GET", "/user/employees/me");
          const emp = me?.employee ?? me;
          divisionCode = emp?.divisionCode ?? emp?.divisionId ?? undefined;
        }
        const emps = await safeData(
          "GET",
          "/user/search/employees",
          divisionCode === undefined ? { pageSize: "100" } : { divisionCode, pageSize: "100" },
        );
        const members = employeeList(emps);
        const ids = new Set(members.map(userIdOf).filter((x) => x !== null && x !== undefined).map(String));
        const projects = await listProjects();
        const allTasks = await scanProjectTasks(projects, { maxPages: 1 });
        const byWorker = new Map();
        for (const task of allTasks) {
          for (const w of task.workers) {
            if (!ids.has(String(w.userId))) continue;
            const list = byWorker.get(String(w.userId)) ?? [];
            if (list.length < 20) list.push(task);
            byWorker.set(String(w.userId), list);
          }
        }
        return show({
          divisionCode: divisionCode ?? null,
          period: { startDateTime: start, endDateTime: end },
          members: members.map((m) => {
            const uid = String(userIdOf(m) ?? "");
            return {
              ...pick(m, ["userId", "fullname", "name", "divisionName", "responsibility"]),
              tasks: byWorker.get(uid) ?? [],
            };
          }),
        });
      }
      case "flow_find_chat_rooms": {
        return showApi(await api("GET", "/user/chats", pick(args, ["cursor", "size", "roomId", "projectId", "userName", "searchWord"])));
      }
      case "flow_read_chat_messages": {
        return showApi(
          await api("GET", `/user/chats/${enc(args.roomId)}/messages`, pick(args, ["cursor", "size"])),
        );
      }
      case "flow_search_chat_messages": {
        return showApi(
          await api("GET", "/user/search/chat-messages", pick(args, ["roomId", "searchWord", "cursor", "size"])),
        );
      }
      case "send_flow_chat_message": {
        if (args.roomId === undefined || args.roomId === null || args.roomId === "") {
          if (args.receiverId === undefined || args.receiverId === null || args.receiverId === "") {
            return { content: [{ type: "text", text: "roomId or receiverId is required" }], isError: true };
          }
          return showApi(
            await api("POST", "/user/chats/direct-messages", undefined, {
              receiverId: String(args.receiverId),
              contents: String(args.contents ?? ""),
            }),
          );
        }
        return showApi(
          await api("POST", `/user/chats/${enc(args.roomId)}/messages`, undefined, { contents: String(args.contents ?? "") }),
        );
      }
      case "flow_get_attachments": {
        const out = {};
        if (args.postId !== undefined && args.postId !== null && args.postId !== "") {
          const [post, comments] = await Promise.all([
            safeData("GET", `/user/posts/${enc(args.postId)}`),
            args.includeComments === false
              ? Promise.resolve(null)
              : safeData("GET", `/user/comments/${enc(args.postId)}`, { size: "100", replyYn: "Y" }),
          ]);
          out.post = collectAttachments(post);
          if (comments !== null) out.comments = collectAttachments(comments);
        }
        if (args.roomId !== undefined && args.roomId !== null && args.roomId !== "") {
          const data = await safeData("GET", `/user/chats/${enc(args.roomId)}/messages`, { size: "100" });
          const messages = data?.messages ?? [];
          if (args.messageId !== undefined && args.messageId !== null && args.messageId !== "") {
            const one = Array.isArray(messages)
              ? messages.find((m) => String(m?.messageId) === String(args.messageId))
              : null;
            out.message = one ?? null;
            out.attachments = collectAttachments(one);
          } else {
            out.messages = Array.isArray(messages)
              ? messages.map((m) => ({
                  messageId: m?.messageId,
                  registerName: m?.registerName,
                  registeredDateTime: m?.registeredDateTime,
                  attachments: collectAttachments(m),
                }))
              : messages;
          }
        }
        if (Object.keys(out).length === 0) {
          return { content: [{ type: "text", text: "postId or roomId is required" }], isError: true };
        }
        return show(out);
      }
      case "flow_upload_attachment": {
        const put = await api("POST", "/user/drive/files/presigned-put", undefined, {
          name: args.name,
          mimeType: args.mimeType,
          ...(args.folderId === undefined ? {} : { folderId: args.folderId }),
          ...(args.sizeBytes === undefined ? {} : { sizeBytes: args.sizeBytes }),
        });
        if (!put.ok) return showApi(put);
        const d = dataOf(put);
        if (!d?.presignedUrl || !d?.uploadToken) return fail(`presigned-put response missing fields: ${put.text.slice(0, 300)}`);
        const headers = {};
        if (Array.isArray(d.uploadHeaders)) {
          for (const h of d.uploadHeaders) if (h?.name) headers[h.name] = h.value;
        } else if (d.uploadHeaders && typeof d.uploadHeaders === "object") {
          Object.assign(headers, d.uploadHeaders);
        }
        const buf = Buffer.from(String(args.contentBase64 ?? ""), "base64");
        if (!headers["Content-Type"] && !headers["content-type"]) headers["Content-Type"] = String(args.mimeType);
        const res = await fetch(d.presignedUrl, { method: "PUT", headers, body: buf });
        if (!res.ok) return fail(`upload PUT failed: ${res.status} ${res.statusText}`);
        const fin = await api("POST", "/user/drive/files/finalize", undefined, { uploadToken: d.uploadToken });
        if (!fin.ok) return showApi(fin);
        return show({ fileId: d.fileId ?? null, bytes: buf.length, file: dataOf(fin)?.file ?? dataOf(fin) });
      }
      case "flow_save_attachment": {
        const attachId = String(args.attachId ?? "");
        if (attachId === "") return { content: [{ type: "text", text: "attachId is required" }], isError: true };
        let root = null;
        if (args.postId !== undefined && args.postId !== null && args.postId !== "") {
          root = { post: await safeData("GET", `/user/posts/${enc(args.postId)}`) };
          if (args.commentId !== undefined && args.commentId !== null && args.commentId !== "") {
            root.replies = await safeData("GET", `/user/comments/${enc(args.postId)}/replies/${enc(args.commentId)}`, { size: "100" });
          } else {
            root.comments = await safeData("GET", `/user/comments/${enc(args.postId)}`, { size: "100", replyYn: "Y" });
          }
        } else if (args.roomId !== undefined && args.roomId !== null && args.roomId !== "") {
          root = await safeData("GET", `/user/chats/${enc(args.roomId)}/messages`, { size: "100" });
        } else {
          return { content: [{ type: "text", text: "postId or roomId is required" }], isError: true };
        }
        let found = findAttachment(root, attachId);
        if (found.url === null && args.postId !== undefined && args.commentId !== undefined) {
          const wider = await safeData("GET", `/user/comments/${enc(args.postId)}`, { size: "100", replyYn: "Y" });
          found = findAttachment(wider, attachId);
        }
        if (found.url === null) return fail(`attachment ${attachId} not found or has no download URL`);
        const res = await fetch(found.url);
        if (!res.ok) return fail(`download failed: ${res.status} ${res.statusText}`);
        const buf = Buffer.from(await res.arrayBuffer());
        const name = found.meta?.fileName ?? found.meta?.fileNm ?? null;
        const contentType = res.headers.get("content-type") ?? "";
        if (args.savePath !== undefined && args.savePath !== null && args.savePath !== "") {
          const savePath = String(args.savePath);
          await mkdir(dirname(savePath), { recursive: true });
          await writeFile(savePath, buf);
          return show({ saved: savePath, bytes: buf.length, name, contentType });
        }
        if (/^text\/|json|xml/i.test(contentType) && buf.length <= 60000) {
          return show({ name, contentType, bytes: buf.length, text: buf.toString("utf8") });
        }
        if (buf.length <= 12000) {
          return show({ name, contentType, bytes: buf.length, base64: buf.toString("base64") });
        }
        return show({
          name,
          contentType,
          bytes: buf.length,
          note: "file is large; pass savePath to write it on the server",
        });
      }
      default:
        return { content: [{ type: "text", text: `unknown tool ${name}` }], isError: true };
    }
  } catch (error) {
    return fail(error);
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (line) void handle(line);
  }
});

async function handle(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id === undefined) return;
  try {
    if (msg.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "flow-openapi-bridge", version: "0.3.0" },
        },
      });
      return;
    }
    if (msg.method === "tools/list") {
      send({ jsonrpc: "2.0", id: msg.id, result: { tools: TOOLS } });
      return;
    }
    if (msg.method === "tools/call") {
      const result = await callTool(msg.params?.name, msg.params?.arguments ?? {});
      send({ jsonrpc: "2.0", id: msg.id, result });
      return;
    }
    if (msg.method === "ping") {
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
      return;
    }
    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `unknown method ${msg.method}` } });
  } catch (error) {
    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(error) } });
  }
}
