import Link from "next/link";

/**
 * The source attribution of the shared dataset.
 *
 * The wording comes from the dataset README. No external service is called
 * here: the attribution states where the data came from.
 */
export function Attribution() {
  return (
    <footer className="mt-10 border-t border-zinc-200 pt-4 text-xs text-zinc-500">
      <p>
        Dữ liệu bản đồ và đường đi: ©{" "}
        <a
          href="https://www.openstreetmap.org/copyright"
          className="underline"
          rel="noreferrer"
          target="_blank"
        >
          OpenStreetMap
        </a>{" "}
        contributors, giấy phép ODbL. Định tuyến:{" "}
        <a
          href="https://project-osrm.org/"
          className="underline"
          rel="noreferrer"
          target="_blank"
        >
          OSRM
        </a>
        . Thời tiết:{" "}
        <a
          href="https://open-meteo.com/"
          className="underline"
          rel="noreferrer"
          target="_blank"
        >
          Open-Meteo
        </a>
        , CC BY 4.0.
      </p>
      <p className="mt-2">
        <Link href="/places" className="underline">
          Tìm địa điểm
        </Link>
      </p>
    </footer>
  );
}
