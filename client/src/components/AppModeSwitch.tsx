import { modeLabel, type AppMode } from "@/lib/appMode";

/**
 * "As participant | As venue | As organiser" at the top of the profile menu
 * (board U2b): one option per role the account has, participant first.
 * Rendered only when the account has a business role. With more than one
 * role the options wrap onto two rows, so every label stays readable.
 */
export function AppModeSwitch({
  mode,
  options,
  onChange,
}: {
  mode: AppMode;
  options: AppMode[];
  onChange: (mode: AppMode) => void;
}) {
  const columns = options.length <= 2 ? "grid-cols-2" : options.length === 3 ? "grid-cols-3" : "grid-cols-2";
  return (
    <div
      role="radiogroup"
      aria-label="Use the app as"
      className={`grid ${columns} gap-1 rounded-xl bg-gray-100 p-1 dark:bg-gray-800`}
      data-testid="app-mode-switch"
    >
      {options.map((option) => {
        const active = option === mode;
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (!active) onChange(option);
            }}
            className={`truncate rounded-lg px-2 py-1.5 text-xs font-semibold transition-colors ${
              active
                ? "bg-white text-primary shadow-sm dark:bg-gray-950 dark:text-white"
                : "text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200"
            }`}
            data-testid={`app-mode-${option}`}
          >
            {modeLabel(option)}
          </button>
        );
      })}
    </div>
  );
}
