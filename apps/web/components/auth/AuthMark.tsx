import { Mark } from "@/components/Mark";
import styles from "@/app/(auth)/auth.module.css";

/** The sign-in screens' way home: the Jade mark and wordmark, as on the site's header. */
export function AuthMark() {
  return (
    <a className={styles.mark} href="/" aria-label="Jade home">
      <Mark size={20} />
      <span>Jade</span>
    </a>
  );
}
