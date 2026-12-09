import type { AppMode } from "@/lib/appMode";

/**
 * "As participant | As organiser" at the top of the profile menu (board U2b).
 * Rendered only when the account has a business role.
 */
export function AppModeSwitch({
  mode,
  b2bLabel,
  onChange,
}: {
  mode: AppMode;
  b2bLabel: string;
  onChange: (mode: AppMode) => void;
}) {
  const options: Array<{ id: AppMode; label: string }> = [
    { id: "participant", label: "As participant" },
    { id: "b2b", label: b2bLabel },
  ];
  return (
    <div
      role="radiogroup"
      aria-label="Use the app as"
      className="grid grid-cols-2 gap-1 rounded-full bg-gray-100 p-1 dark:bg-gray-800"
      data-testid="app-mode-switch"
    >
      {options.map((option) => {
        const active = option.id === mode;
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (!active) onChange(option.id);
            }}
            className={`truncate rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
              active
                ? "bg-white text-gray-900 shadow-sm dark:bg-gray-950 dark:text-white"
                : "text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200"
            }`}
            data-testid={`app-mode-${option.id}`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
