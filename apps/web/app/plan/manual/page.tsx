import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";

import {
  ApiError,
  getGroup,
  getPlace,
  listGroups,
  openRequest,
  searchPlaces,
} from "../../../lib/api";
import { loadActiveGroup } from "../../../lib/active-group";
import type { GroupChoice } from "../../../lib/group-selection";
import { getAccessToken } from "../../../lib/session";
import { todayInVietnam } from "../../../lib/validation";
import type { PickableItem, PickablePlace } from "../../../lib/manual-mode";
import { ManualPlanner } from "../../../components/travel/manual-planner";
import { startManualPlan } from "./actions";

export const metadata: Metadata = {
  title: "Tự lập lịch trình",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * Manual Mode: the user builds the schedule, the backend still judges it.
 *
 * The data is exactly the data the agent flow uses, from the same endpoints:
 * the caller's groups, the public places, each place's menu and the selected
 * group's members. No model is called on this page or by its action.
 */
export default async function ManualPlanPage() {
  await connection();

  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fplan%2Fmanual");
  }

  let choice: GroupChoice;
  let groups: Awaited<ReturnType<typeof listGroups>>;

  try {
    ({ groups, choice } = await loadActiveGroup(token));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      redirect("/login?next=%2Fplan%2Fmanual");
    }

    throw error;
  }

  // The starting point is picked by name in the agent form; here the whole
  // catalogue is the palette, so it is read once. A failure leaves an empty
  // palette rather than a broken page.
  let places: PickablePlace[] = [];

  try {
    const result = await searchPlaces({ limit: "200" });

    places = result.items
      .map((place) => ({
        id: place.id,
        name: place.name,
        categoryVi: place.categoryVi,
        district: place.district,
        priceLevel: place.priceLevel,
        typicalDurationMin: place.typicalDurationMin,
        ticketPriceVnd: place.ticketPriceVnd,
      }))
      .sort((left, right) => left.name.localeCompare(right.name, "vi"));
  } catch {
    places = [];
  }

  // Menu items and prices for every place, read once so a stop can offer them.
  const itemsByPlace: Record<string, PickableItem[]> = {};
  const prices: Record<string, number> = {};

  await Promise.all(
    places.map(async (place) => {
      try {
        const detail = await getPlace(place.id);

        itemsByPlace[place.id] = detail.menuItems.map((item) => ({
          itemId: item.itemId,
          name: item.name,
          priceVnd: item.priceVnd,
        }));

        for (const item of detail.menuItems) {
          prices[`${place.id}|${item.itemId}`] = item.priceVnd;
        }
      } catch {
        // A place whose detail cannot be read is still addable as a stop; it
        // simply offers no items, which Save validates like any other.
        itemsByPlace[place.id] = [];
      }
    }),
  );

  // Members for EVERY group the form offers, not only the cookie-selected
  // one: the group select can be changed on this page, and the payer list must
  // follow it. Loading only the pre-selected group left "Chọn người trả"
  // empty whenever the user picked another group (or none was selected), so
  // items got memberIds [] and the form could never be submitted. A group
  // that cannot be read simply has no entry, which the planner shows as no
  // selectable payer for that group.
  const membersByGroup: Record<string, { id: string; name: string }[]> = {};

  await Promise.all(
    groups.map(async (candidate) => {
      try {
        const group = await getGroup(token, candidate.id);

        membersByGroup[candidate.id] = group.members
          .filter((member) => member.status === "active")
          .map((member) => ({ id: member.userId, name: member.displayName }));
      } catch {
        membersByGroup[candidate.id] = [];
      }
    }),
  );

  // Opening this page is the start of one measured request in manual mode,
  // the same boundary as the agent page: the server records it with its own
  // clock, and the id is carried to the draft and Save. A failure leaves the
  // page usable and the request unmeasured.
  const opened = await openRequest(token, "manual");

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <header className="mb-6 border-b border-border/70 pb-5">
        <p className="eyebrow">Chuyến đi mới</p>
        <h1 className="display-title mt-2 text-3xl">Tự lập lịch trình</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Tự chọn điểm dừng và xếp giờ. Backend kiểm tra lịch trình bằng đúng bộ
          kiểm tra của agent, và bạn xem lại trước khi Lưu.
        </p>
        <p className="mt-2 text-sm">
          <Link href="/plan" className="underline">
            Dùng agent thay vì tự chọn
          </Link>
        </p>
      </header>

      {places.length === 0 && (
        <p className="mb-4 rounded-md border border-warning/40 bg-warning/8 px-4 py-3 text-sm text-warning">
          Không tải được danh sách địa điểm, nên chưa thêm điểm dừng nào được.
          Tải lại trang để thử lại.
        </p>
      )}

      {groups.length === 0 && (
        <p className="mb-4 rounded-md border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
          Bạn chưa ở trong nhóm nào.{" "}
          <Link href="/groups" className="underline">
            Tạo hoặc tham gia một nhóm
          </Link>{" "}
          trước.
        </p>
      )}

      <ManualPlanner
        action={startManualPlan}
        places={places}
        itemsByPlace={itemsByPlace}
        membersByGroup={membersByGroup}
        today={todayInVietnam()}
        groups={groups.map((group) => ({ id: group.id, name: group.name }))}
        defaultGroupId={choice.status === "selected" ? choice.group.id : ""}
        prices={prices}
        requestId={opened?.requestId ?? ""}
        mode={opened?.mode ?? ""}
      />
    </div>
  );
}
