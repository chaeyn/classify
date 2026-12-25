export type TodoSource = 'home' | 'chat' | 'brief'

export type Todo = {
  readonly id: string
  readonly date: string
  readonly text: string
  readonly done: boolean
  readonly source: TodoSource
  readonly createdAt: string
  readonly doneAt: string | null
}

export type TodoListResult = {
  readonly date: string
  readonly todos: readonly Todo[]
}

export type TodoSetPatch = {
  readonly done?: boolean
  readonly text?: string
}

export type TodosApi = {
  list(date?: string): Promise<TodoListResult>
  add(text: string, source?: TodoSource): Promise<Todo>
  set(id: string, patch: TodoSetPatch): Promise<Todo>
  remove?(id: string): Promise<unknown>
}

export const TODOS_MAX_TEXT = 200

export const TODOS_CHANNELS = {
  list: 'todos:list',
  add: 'todos:add',
  set: 'todos:set',
} as const
