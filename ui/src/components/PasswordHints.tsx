import { passwordRequirements } from '../lib/validation';
import { IconCheck, IconX } from './Icons';

/**
 * Live checklist of the server's password rules, shown under the first-run
 * administrator form and the password-change form.
 */
export function PasswordHints({ password }: { password: string }) {
  const requirements = passwordRequirements(password);
  const { classes } = requirements;
  const hasInput = password.length > 0;
  const controlOk = hasInput && requirements.controlCharsOk;
  const controlBad = requirements.hasControlChars;

  return (
    <div className="pw-hints" aria-label="Password requirements">
      <div className={`pw-hint ${hasInput && requirements.lengthOk ? 'is-met' : ''}`}>
        <span className="pw-hint-mark" aria-hidden="true">
          {hasInput && requirements.lengthOk ? <IconCheck size={12} /> : null}
        </span>
        <span>12–256 characters</span>
      </div>
      <div className={`pw-hint ${hasInput && requirements.classesOk ? 'is-met' : ''}`}>
        <span className="pw-hint-mark" aria-hidden="true">
          {hasInput && requirements.classesOk ? <IconCheck size={12} /> : null}
        </span>
        <span>At least 3 of: lowercase, uppercase, digit, symbol</span>
      </div>
      <div className={`pw-hint ${controlOk ? 'is-met' : controlBad ? 'is-error' : ''}`}>
        <span className="pw-hint-mark" aria-hidden="true">
          {controlOk ? <IconCheck size={12} /> : controlBad ? <IconX size={12} /> : null}
        </span>
        <span>No control characters</span>
      </div>
      <div className="pw-classes">
        <span className={`pw-chip ${hasInput && classes.lower ? 'is-met' : ''}`}>lowercase</span>
        <span className={`pw-chip ${hasInput && classes.upper ? 'is-met' : ''}`}>uppercase</span>
        <span className={`pw-chip ${hasInput && classes.digit ? 'is-met' : ''}`}>digit</span>
        <span className={`pw-chip ${hasInput && classes.symbol ? 'is-met' : ''}`}>symbol</span>
      </div>
    </div>
  );
}
