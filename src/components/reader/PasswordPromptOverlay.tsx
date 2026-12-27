import { AlertCircleIcon, EyeIcon, EyeOffIcon, LockIcon } from "../../icons"

interface PasswordPromptOverlayProps {
  docName: string
  passwordInput: string
  setPasswordInput: (value: string) => void
  showPassword: boolean
  setShowPassword: React.Dispatch<React.SetStateAction<boolean>>
  passwordError: string | null
  setPasswordError: (value: string | null) => void
  isUnlocking: boolean
  isSplitPane: boolean
  onBackToLibrary: () => void
  onSubmit: () => void
}

export default function PasswordPromptOverlay({
  docName,
  passwordInput,
  setPasswordInput,
  showPassword,
  setShowPassword,
  passwordError,
  setPasswordError,
  isUnlocking,
  isSplitPane,
  onBackToLibrary,
  onSubmit,
}: PasswordPromptOverlayProps) {
  return (
    <div className="flex-1 flex items-center justify-center p-6">
      <div
        role="dialog"
        aria-label="Unlock password-protected PDF"
        className="w-full max-w-[360px] rounded-2xl border border-border/80 bg-card/95 p-5 shadow-2xl backdrop-blur-md modal-pop"
      >
        <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
          <LockIcon size={18} />
        </div>
        <h2 className="mt-3 text-center text-sm font-semibold tracking-tight text-foreground">
          Password Required
        </h2>
        <div className="mt-1.5 flex justify-center">
          <span
            title={docName}
            className="max-w-full truncate rounded-md bg-secondary/80 px-2 py-0.5 font-mono text-[11px] text-muted-foreground"
          >
            {docName}
          </span>
        </div>
        <p className="mt-2 text-center text-xs text-muted-foreground">
          This PDF is encrypted. Enter its password to unlock.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            onSubmit()
          }}
          className="mt-4 space-y-3"
        >
          <div className="relative flex items-center">
            <input
              type={showPassword ? "text" : "password"}
              value={passwordInput}
              onChange={(e) => {
                setPasswordInput(e.target.value)
                if (passwordError) setPasswordError(null)
              }}
              autoFocus
              placeholder="Enter document password"
              aria-label="Document password"
              aria-invalid={Boolean(passwordError)}
              className="h-9 w-full rounded-lg border border-border bg-[var(--surface-subtle)] pl-3 pr-9 text-xs text-foreground placeholder:text-muted-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-ring/25"
            />
            <button
              type="button"
              onClick={() => setShowPassword((s) => !s)}
              title={showPassword ? "Hide password" : "Show password"}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="absolute right-1.5 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
              {showPassword ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
            </button>
          </div>
          {passwordError && (
            <div
              role="alert"
              className="flex items-center gap-1.5 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger)]/10 px-2.5 py-1.5 text-[11px] text-[var(--status-danger)]"
            >
              <AlertCircleIcon size={13} className="shrink-0" />
              <span>{passwordError}</span>
            </div>
          )}
          <div className="flex items-center gap-2 pt-0.5">
            {!isSplitPane && (
              <button
                type="button"
                onClick={onBackToLibrary}
                className="flex-1 h-9 rounded-lg border border-border bg-secondary/50 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
              >
                Back
              </button>
            )}
            <button
              type="submit"
              disabled={isUnlocking}
              className="flex-1 h-9 rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground shadow-xs hover:opacity-95 disabled:opacity-50 transition-opacity"
            >
              {isUnlocking ? "Unlocking…" : "Unlock PDF"}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
