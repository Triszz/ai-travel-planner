/**
 * The source attribution of the shared dataset.
 *
 * The wording comes from the dataset README. No external service is called
 * here: the attribution states where the data came from. The illustrations the
 * UI draws itself are not listed, because they are not someone else's work.
 */
export function Attribution() {
  return (
    <p className="mt-12 border-t border-border/70 pt-5 text-xs leading-relaxed text-muted-foreground">
      Dữ liệu bản đồ và đường đi: ©{" "}
      <a
        href="https://www.openstreetmap.org/copyright"
        className="underline decoration-border underline-offset-2 hover:text-foreground"
        rel="noreferrer"
        target="_blank"
      >
        OpenStreetMap
      </a>{" "}
      contributors, giấy phép ODbL. Định tuyến:{" "}
      <a
        href="https://project-osrm.org/"
        className="underline decoration-border underline-offset-2 hover:text-foreground"
        rel="noreferrer"
        target="_blank"
      >
        OSRM
      </a>
      . Thời tiết:{" "}
      <a
        href="https://open-meteo.com/"
        className="underline decoration-border underline-offset-2 hover:text-foreground"
        rel="noreferrer"
        target="_blank"
      >
        Open-Meteo
      </a>
      , CC BY 4.0.
    </p>
  );
}
