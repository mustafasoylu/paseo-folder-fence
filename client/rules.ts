/** Pure logic of the settings screen: form parsing and immutable list edits. No React. */
import { fenceCheck } from "../shared/rpc";
import { type FenceSettings, fenceSettings } from "../shared/settings";

export type Field = "path" | "providers" | "note" | "provider";
export type FieldErrors = Partial<Record<Field, string>>;
export type Parsed<Value> = { ok: true; value: Value } | { ok: false; errors: FieldErrors };

export type RuleList = "fenced" | "allowOnly" | "providerRules";

// The schema's own rules, so the screen accepts exactly what the daemon accepts.
const { shape } = fenceSettings.schema;
const fencedRule = shape.fenced.unwrap().element;
const allowedPath = shape.allowOnly.unwrap().element;
const providerRule = shape.providerRules.unwrap().element;

const messages: Record<Field, string> = {
  path: "A rule path must be absolute or start with ~/",
  providers: "Enter at least one provider ID",
  note: "A note can have at most 200 characters",
  provider: "A provider ID can have at most 200 characters",
};

type Issues = readonly { path: readonly PropertyKey[]; code?: string }[];

/** One message per wrong field. An issue without a field name belongs to the path. */
function fieldErrors(issues: Issues): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of issues) {
    const field = (issue.path[0] ?? "path") as Field;
    errors[field] =
      field === "path" && issue.code === "too_big"
        ? "A path can be at most 4096 characters"
        : messages[field];
  }
  return errors;
}

type Result<Value> = { success: true; data: Value } | { success: false; error: { issues: Issues } };

const toParsed = <Value>(result: Result<Value>): Parsed<Value> =>
  result.success
    ? { ok: true, value: result.data }
    : { ok: false, errors: fieldErrors(result.error.issues) };

/** A blank optional field is left out, not saved as "". */
const optional = <Key extends string>(key: Key, text: string) =>
  (text.trim() ? { [key]: text.trim() } : {}) as Partial<Record<Key, string>>;

export const splitProviders = (text: string) => [
  ...new Set(
    text
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  ),
];

export const parseFencedForm = (form: { path: string; note: string }) =>
  toParsed(fencedRule.safeParse({ path: form.path, ...optional("note", form.note) }));

export const parseAllowForm = (form: { path: string }) =>
  toParsed(allowedPath.safeParse(form.path));

export const parseProviderForm = (form: { path: string; providers: string; note: string }) =>
  toParsed(
    providerRule.safeParse({
      path: form.path,
      providers: splitProviders(form.providers),
      ...optional("note", form.note),
    }),
  );

export function parseCheckForm(form: { path: string; provider: string }) {
  const path = form.path;
  // A folder name may end in a space, so only a blank path is empty.
  if (!path.trim()) return { ok: false as const, errors: { path: "Enter a path" } };
  const result = fenceCheck.input.safeParse({ path, ...optional("provider", form.provider) });
  if (result.success) return toParsed(result);
  const errors = fieldErrors(result.error.issues);
  if (errors.path) errors.path = "This path is too long";
  return { ok: false as const, errors };
}

export const addRule = <List extends RuleList>(
  settings: FenceSettings,
  list: List,
  rule: FenceSettings[List][number],
): FenceSettings => ({ ...settings, [list]: [...settings[list], rule] });

export const removeRule = (
  settings: FenceSettings,
  list: RuleList,
  position: number,
): FenceSettings => ({
  ...settings,
  [list]: settings[list].filter((_, index) => index !== position),
});

export const rulePaths = ({ fenced, allowOnly, providerRules }: FenceSettings) => [
  ...new Set([
    ...fenced.map((rule) => rule.path),
    ...allowOnly,
    ...providerRules.map((rule) => rule.path),
  ]),
];

export const batches = <Item>(items: readonly Item[], size: number): Item[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );
