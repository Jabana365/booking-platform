// What the shared schemas' answers look like here, without depending on their library.
interface Issue {
  code?: string;
  path: PropertyKey[];
  message: string;
  format?: unknown;
  origin?: unknown;
  maximum?: unknown;
  minimum?: unknown;
}
interface Schema {
  shape: object;
  safeParse(data: unknown): { success: boolean; error?: { issues: Issue[] } };
}

export type Errors = Record<string, string>;

function inWords(issue: Issue, missing: boolean): string {
  const text = issue.origin === 'string';
  if (missing) return 'This is required.';
  if (issue.format === 'email') return 'Enter an email address such as name@example.com.';
  if (issue.code === 'too_big') {
    return text
      ? `Use at most ${String(issue.maximum)} characters.`
      : `Enter ${String(issue.maximum)} or less.`;
  }
  if (issue.code === 'too_small') {
    return text
      ? `Use at least ${String(issue.minimum)} characters.`
      : `Enter ${String(issue.minimum)} or more.`;
  }
  return `${issue.message.charAt(0).toUpperCase()}${issue.message.slice(1)}.`;
}

// What was typed, made ready to send: only fields the schema knows, trimmed, empty ones left out.
// The schema is the API's own, so what passes here passes there.
export function formBody(
  schema: Schema,
  values: Record<string, unknown>,
): { body: Record<string, unknown> } | { errors: Errors } {
  const body: Record<string, unknown> = {};
  for (const name of Object.keys(schema.shape)) {
    let value = values[name];
    // A password's spaces are part of it.
    if (typeof value === 'string' && !/password/i.test(name)) value = value.trim();
    if (value !== undefined && value !== '') body[name] = value;
  }
  const checked = schema.safeParse(body);
  if (checked.success) return { body };
  const errors: Errors = {};
  for (const issue of checked.error?.issues ?? []) {
    const name = String(issue.path[0] ?? '');
    errors[name] ??= inWords(issue, name !== '' && body[name] === undefined);
  }
  return { errors };
}
