import type { ScheduleStop } from "../lib/api";

/**
 * The menu items chosen at one stop: what each is, how many, and for whom.
 *
 * Names come from the place data and the group's members. A name that cannot
 * be found falls back to its id, so an item or a person never disappears from
 * the list because a lookup failed.
 */
export function SelectedItems({
  items,
  itemNames,
  memberNames,
}: {
  items: ScheduleStop["selectedItems"];
  itemNames: ReadonlyMap<string, string>;
  memberNames: ReadonlyMap<string, string>;
}) {
  if (items.length === 0) {
    return null;
  }

  return (
    <ul className="mt-2 flex flex-col gap-1 text-xs text-muted-foreground">
      {items.map((item) => (
        <li key={item.itemId}>
          <span className="text-foreground">
            {itemNames.get(item.itemId) ?? item.itemId}
          </span>{" "}
          × {item.quantity}
          {item.memberIds.length > 0 && (
            <>
              {" · cho "}
              {item.memberIds
                .map((memberId) => memberNames.get(memberId) ?? memberId)
                .join(", ")}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
