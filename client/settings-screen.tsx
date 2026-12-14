import {
  type PluginSurfaceProps,
  type SettingsState,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { fenceCheck, fenceResolvePaths } from "../shared/rpc";
import { type FenceSettings, fenceSettings } from "../shared/settings";
import { takePendingCheck } from "./pending-check";
import {
  addRule,
  batches,
  type Field,
  type FieldErrors,
  type Parsed,
  parseAllowForm,
  parseCheckForm,
  parseFencedForm,
  parseProviderForm,
  removeRule,
  type RuleList,
  rulePaths,
} from "./rules";

type Theme = PluginSurfaceProps["theme"];
type Settings = SettingsState<typeof fenceSettings.schema>;
type Ready = Extract<Settings, { status: "ready" }>;
type Area = "status" | RuleList;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function Note({
  theme,
  tone = "muted",
  inset = false,
  children,
}: {
  theme: Theme;
  tone?: "muted" | "success" | "warning" | "danger";
  /** Matches the padding of the card rows, for text inside a card. */
  inset?: boolean;
  children: ReactNode;
}) {
  const color = {
    muted: theme.colors.foregroundMuted,
    success: theme.colors.statusSuccess,
    warning: theme.colors.statusWarning,
    danger: theme.colors.statusDanger,
  }[tone];
  return (
    <Text
      accessibilityRole={tone === "warning" || tone === "danger" ? "alert" : undefined}
      style={{
        color,
        fontSize: theme.fontSize?.sm ?? 12,
        paddingHorizontal: inset ? 16 : 4,
        paddingBottom: inset ? 12 : 8,
      }}
    >
      {children}
    </Text>
  );
}

interface FormField<Key extends Field> {
  key: Key;
  label: string;
  placeholder: string;
  hint?: string;
}

/** Text fields that stack on compact windows. */
function Fields<Key extends Field>({
  fields,
  draft,
  errors,
  compact,
  disabled,
  version,
  onChange,
}: {
  fields: readonly FormField<Key>[];
  draft: Record<Key, string>;
  errors: FieldErrors;
  compact: boolean;
  disabled: boolean;
  /** Raising it remounts the inputs, which own their text. */
  version: number;
  onChange(key: Key, text: string): void;
}) {
  return (
    <View style={{ flexDirection: compact ? "column" : "row" }}>
      {fields.map((field) => (
        <View key={`${field.key}-${version}`} style={compact ? undefined : { flex: 1 }}>
          <SettingsInput
            label={field.label}
            hint={field.hint}
            placeholder={field.placeholder}
            initialValue={draft[field.key]}
            error={errors[field.key]}
            disabled={disabled}
            onChangeText={(text) => onChange(field.key, text)}
          />
        </View>
      ))}
    </View>
  );
}

interface AddForm<Key extends Field> {
  draft: Record<Key, string>;
  errors: FieldErrors;
  version: number;
  onChange(key: Key, text: string): void;
  setErrors(errors: FieldErrors): void;
  reset(): void;
}

/**
 * Text values and errors of one add form. The screen owns them, so a settings status change
 * that unmounts the lists keeps what was typed.
 */
function useAddFormState<Key extends Field>(empty: Record<Key, string>): AddForm<Key> {
  const [draft, setDraft] = useState(empty);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [version, setVersion] = useState(0);
  return {
    draft,
    errors,
    version,
    onChange: (key: Key, text: string) => setDraft((current) => ({ ...current, [key]: text })),
    setErrors,
    reset() {
      setDraft(empty);
      setErrors({});
      setVersion((current) => current + 1);
    },
  };
}

interface Row {
  path: string;
  detail?: string;
}

interface RuleSectionProps<Key extends Field, Value> {
  theme: Theme;
  compact: boolean;
  title: string;
  description?: string;
  emptyText: string;
  rows: Row[];
  problems: ReadonlyMap<string, string>;
  /** What an unresolvable rule of this list does. */
  consequence: string;
  disabled: boolean;
  fields: readonly FormField<Key>[];
  form: AddForm<Key>;
  parse(draft: Record<Key, string>): Parsed<Value>;
  onAdd(value: Value): Promise<boolean>;
  onRemove(position: number): void;
  saveFailure: ReactNode;
}

function RuleSection<Key extends Field, Value>(props: RuleSectionProps<Key, Value>) {
  const { theme, rows, problems, disabled, form } = props;

  async function submit() {
    const parsed = props.parse(form.draft);
    form.setErrors(parsed.ok ? {} : parsed.errors);
    // A failed save keeps the draft so it can be tried again.
    if (parsed.ok && (await props.onAdd(parsed.value))) form.reset();
  }

  return (
    <SettingsSection title={props.title}>
      {props.description ? <Note theme={theme}>{props.description}</Note> : null}
      <SettingsCard>
        {rows.length === 0 ? <SettingsRow label={props.emptyText} /> : null}
        {rows.map((row, position) => {
          const problem = problems.get(row.path);
          return (
            // Lists may hold the same path twice, so the position is part of the key.
            <View key={`${position}:${row.path}`}>
              <SettingsAction
                label={row.path}
                hint={row.detail}
                actionLabel="Remove"
                disabled={disabled}
                onPress={() => props.onRemove(position)}
              />
              {problem ? (
                <Note theme={theme} tone="warning" inset>
                  This path {problem}. A rule that can't be resolved on this host, for example a
                  Windows path on a macOS daemon, {props.consequence}.
                </Note>
              ) : null}
            </View>
          );
        })}
        <Fields
          fields={props.fields}
          draft={form.draft}
          errors={form.errors}
          version={form.version}
          onChange={form.onChange}
          compact={props.compact}
          disabled={disabled}
        />
        <SettingsAction
          label={`Add to ${props.title.toLowerCase()}`}
          actionLabel="Add"
          disabled={disabled}
          onPress={() => void submit()}
        />
      </SettingsCard>
      {props.saveFailure}
    </SettingsSection>
  );
}

function useRuleProblems(values: FenceSettings, revision: string) {
  const resolvePaths = useRpc(fenceResolvePaths);
  const paths = rulePaths(values);
  // The RPC takes at most 4096 characters per path; longer ones are marked here.
  const tooLong = paths.filter((path) => path.length > 4096);
  const checkable = paths.filter((path) => path.length <= 4096);
  const query = useQuery({
    queryKey: ["folder-fence", "resolve-paths", revision, paths],
    enabled: paths.length > 0,
    retry: false,
    // Keeps the warnings on screen while the paths are checked again after a save.
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const problems = new Map<string, string>();
      for (const path of tooLong) problems.set(path, "is too long");
      // The RPC takes at most 500 paths.
      for (const batch of batches(checkable, 500)) {
        const { results } = await resolvePaths({ paths: batch });
        for (const result of results) {
          if (!result.ok) problems.set(result.path, result.problem ?? "can't be resolved");
        }
      }
      return problems;
    },
  });
  return {
    problems: query.data ?? new Map<string, string>(),
    loading: query.isLoading,
    error: query.error,
    retry: () => void query.refetch(),
  };
}

type RuleForms = {
  fenced: AddForm<"path" | "note">;
  allowOnly: AddForm<"path">;
  providerRules: AddForm<"path" | "providers" | "note">;
};

function Rules({
  settings,
  theme,
  compact,
  forms,
}: {
  settings: Ready;
  theme: Theme;
  compact: boolean;
  forms: RuleForms;
}) {
  const { values, revision, saving } = settings;
  const [savedFrom, setSavedFrom] = useState<Area>("status");
  const resolution = useRuleProblems(values, revision);

  const save = (area: Area, next: FenceSettings) => {
    setSavedFrom(area);
    return settings.save(next, revision);
  };

  // Shown beside the control that failed to save.
  const saveFailure = (area: Area) =>
    savedFrom === area && settings.saveError ? (
      <View>
        <Note theme={theme} tone="danger">
          Not saved: {settings.saveError}
        </Note>
        <SettingsCard>
          <SettingsAction
            label="Read the stored settings again"
            actionLabel="Reload"
            onPress={() => void settings.reload()}
          />
        </SettingsCard>
      </View>
    ) : null;

  const shared = (list: RuleList) => ({
    theme,
    compact,
    disabled: saving,
    problems: resolution.problems,
    saveFailure: saveFailure(list),
    onRemove: (position: number) => void save(list, removeRule(values, list, position)),
  });

  const pathField = { key: "path", label: "Folder", placeholder: "~/example" } as const;
  const noteField = { key: "note", label: "Note (optional)", placeholder: "Why" } as const;

  return (
    <Fragment>
      <SettingsSection title="Status">
        <SettingsCard>
          <SettingsSwitch
            label="Enabled"
            value={values.enabled}
            disabled={saving}
            onValueChange={(enabled) => void save("status", { ...values, enabled })}
          />
          <SettingsSwitch
            label="Block history opens"
            hint="Covers only opens that start the provider; old chats stay readable in the app."
            value={values.blockHistoryOpens}
            disabled={saving}
            onValueChange={(blockHistoryOpens) =>
              void save("status", { ...values, blockHistoryOpens })
            }
          />
        </SettingsCard>
        {saveFailure("status")}
        {resolution.loading ? <Note theme={theme}>Checking rule paths…</Note> : null}
        {resolution.error ? (
          <View>
            <Note theme={theme} tone="danger">
              Couldn't check the rule paths: {errorText(resolution.error)}
            </Note>
            <SettingsCard>
              <SettingsAction
                label="Check the rule paths again"
                actionLabel="Retry"
                onPress={resolution.retry}
              />
            </SettingsCard>
          </View>
        ) : null}
      </SettingsSection>

      <RuleSection
        {...shared("fenced")}
        title="Fenced folders"
        emptyText="No fenced folders"
        consequence="makes every check refuse"
        rows={values.fenced.map((rule) => ({ path: rule.path, detail: rule.note }))}
        fields={[pathField, noteField]}
        form={forms.fenced}
        parse={parseFencedForm}
        onAdd={(rule) => save("fenced", addRule(values, "fenced", rule))}
      />

      <RuleSection
        {...shared("allowOnly")}
        title="Allow only"
        description="When this list is not empty, everything outside it is refused."
        emptyText="No allow only folders"
        consequence="makes every check refuse"
        rows={values.allowOnly.map((path) => ({ path }))}
        fields={[pathField]}
        form={forms.allowOnly}
        parse={parseAllowForm}
        onAdd={(path) => save("allowOnly", addRule(values, "allowOnly", path))}
      />

      <RuleSection
        {...shared("providerRules")}
        title="Provider rules"
        description="Every rule covering a folder applies, so a provider must be listed in all of them."
        emptyText="No provider rules"
        consequence="makes every provider check refuse"
        rows={values.providerRules.map((rule) => ({
          path: rule.path,
          detail: [rule.providers.join(", "), rule.note].filter(Boolean).join(" · "),
        }))}
        fields={[
          pathField,
          { key: "providers", label: "Providers", placeholder: "claude, codex" },
          noteField,
        ]}
        form={forms.providerRules}
        parse={parseProviderForm}
        onAdd={(rule) => save("providerRules", addRule(values, "providerRules", rule))}
      />
    </Fragment>
  );
}

/** Settings that can't be shown: say why and offer the way out. */
function Unavailable({ settings, theme }: { settings: Settings; theme: Theme }) {
  if (settings.status === "ready") return null;
  if (settings.status === "loading") {
    return (
      <SettingsSection title="Status">
        <Note theme={theme}>Loading settings…</Note>
      </SettingsSection>
    );
  }
  const invalid = settings.status === "invalid";
  return (
    <SettingsSection title="Status">
      <Note theme={theme} tone={invalid ? "warning" : "danger"}>
        {invalid
          ? "The stored settings are invalid. Folder Fence refuses every operation until they are fixed or reset."
          : "Couldn't read the settings."}
      </Note>
      <Note theme={theme}>{settings.error}</Note>
      {settings.saveError ? (
        <Note theme={theme} tone="danger">
          Not saved: {settings.saveError}
        </Note>
      ) : null}
      <SettingsCard>
        <SettingsAction
          label="Read the stored settings again"
          actionLabel="Reload"
          onPress={() => void settings.reload()}
        />
        {invalid ? (
          <SettingsAction
            label="Reset to defaults"
            hint="Removes every rule and leaves the fence enabled."
            actionLabel="Reset"
            disabled={settings.saving}
            onPress={() => void settings.reset()}
          />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

/** The "Check a path" values and last result, kept while the settings status changes. */
function useCheckPath() {
  const check = useRpc(fenceCheck);
  const [draft, setDraft] = useState({ path: "", provider: "" });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [version, setVersion] = useState(0);
  // A Command Center path is handed over once, when the screen first mounts.
  const [waiting, setWaiting] = useState<string | undefined>(undefined);
  const mutation = useMutation({
    mutationFn: ({ input }: { input: { path: string; provider?: string }; revision?: string }) =>
      check(input),
  });

  useEffect(() => {
    const pending = takePendingCheck();
    if (!pending) return;
    setDraft({ path: pending, provider: "" });
    setVersion((current) => current + 1);
    setWaiting(pending);
  }, []);

  return { draft, setDraft, errors, setErrors, version, waiting, setWaiting, mutation };
}

type CheckPathState = ReturnType<typeof useCheckPath>;

function CheckPath({
  state,
  theme,
  compact,
  revision,
}: {
  state: CheckPathState;
  theme: Theme;
  compact: boolean;
  /** A verdict is shown only for the settings it was made under. */
  revision: string | undefined;
}) {
  const { draft, setDraft, errors, setErrors, version, waiting, setWaiting, mutation } = state;

  // The pending folder is checked here, once this section is visible and has a revision.
  useEffect(() => {
    if (!waiting) return;
    setWaiting(undefined);
    const parsed = parseCheckForm({ path: waiting, provider: "" });
    setErrors(parsed.ok ? {} : parsed.errors);
    if (parsed.ok) mutation.mutate({ input: parsed.value, revision });
  }, [waiting, revision]);

  const submit = () => {
    const parsed = parseCheckForm(draft);
    setErrors(parsed.ok ? {} : parsed.errors);
    if (parsed.ok) mutation.mutate({ input: parsed.value, revision });
    else mutation.reset();
  };
  const current = mutation.variables?.revision === revision ? mutation.variables : undefined;
  const verdict = current ? mutation.data?.verdict : undefined;

  return (
    <SettingsSection title="Check a path">
      <SettingsCard>
        <Fields
          fields={[
            { key: "path", label: "Folder", placeholder: "~/example" },
            {
              key: "provider",
              label: "Provider (optional)",
              placeholder: "claude",
              hint: "Provider rules are checked only with a provider.",
            },
          ]}
          draft={draft}
          errors={errors}
          version={version}
          compact={compact}
          disabled={false}
          onChange={(key, text) => {
            setDraft((value) => ({ ...value, [key]: text }));
            mutation.reset();
          }}
        />
        <SettingsAction
          label="Ask the daemon"
          actionLabel="Check"
          disabled={mutation.isPending}
          onPress={submit}
        />
      </SettingsCard>
      {mutation.isPending ? <Note theme={theme}>Checking…</Note> : null}
      {mutation.error ? (
        <Note theme={theme} tone="danger">
          Couldn't check the path: {errorText(mutation.error)}
        </Note>
      ) : null}
      {current && verdict ? (
        <Note theme={theme} tone={verdict.fenced ? "danger" : "success"}>
          {verdict.fenced
            ? `Refused: ${verdict.message}`
            : `Allowed: ${current.input.path}${current.input.provider ? ` with ${current.input.provider}` : ""}`}
        </Note>
      ) : null}
    </SettingsSection>
  );
}

export function FenceSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(fenceSettings);
  // Above the status switch, so an error or a reload doesn't drop what was typed.
  const forms: RuleForms = {
    fenced: useAddFormState({ path: "", note: "" }),
    allowOnly: useAddFormState({ path: "" }),
    providerRules: useAddFormState({ path: "", providers: "", note: "" }),
  };
  // Also above the switch: a reload must not clear the typed path or the last verdict.
  const checkPath = useCheckPath();
  return (
    <View>
      {settings.status === "ready" ? (
        <Rules settings={settings} theme={theme} compact={layout.compact} forms={forms} />
      ) : (
        <Unavailable settings={settings} theme={theme} />
      )}
      {settings.status !== "loading" ? (
        <CheckPath
          state={checkPath}
          theme={theme}
          compact={layout.compact}
          revision={"revision" in settings ? settings.revision : undefined}
        />
      ) : null}
    </View>
  );
}
