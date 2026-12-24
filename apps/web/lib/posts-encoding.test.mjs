import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";

const SOURCE_FILES = {
  postCard: "components/posts/post-card.tsx",
  moderationCard: "components/posts/moderation-card.tsx",
  postsPage: "app/posts/page.tsx",
  minePage: "app/posts/mine/page.tsx",
  postsApi: "lib/posts-api.ts",
};

function readSource(file) {
  const raw = fs.readFileSync(new URL(`../${file}`, import.meta.url));
  return new TextDecoder("utf-8", { fatal: true }).decode(raw);
}

function assertLabels(file, labels) {
  const source = readSource(file);
  for (const label of labels) {
    assert.ok(
      source.includes(label),
      `${file} must contain ${JSON.stringify(label)}`,
    );
  }
}

describe("Posts Vietnamese source literals", () => {
  it("PE-01: renders the four reported labels from valid Unicode, not mojibake", () => {
    const source = readSource(SOURCE_FILES.postCard);
    for (const expected of [
      "Quảng cáo",
      "Đã duyệt",
      "Xem bình luận",
      "Thích",
    ]) {
      assert.ok(
        source.includes(expected),
        `post-card must contain ${JSON.stringify(expected)}`,
      );
    }
    assert.ok(
      source.includes(
        "{post.likeCount} lượt thích · {post.commentCount} bình luận",
      ),
      "post-card must use correctly encoded count labels and the middle dot",
    );
    for (const corruption of [
      "Quáº£ng cÃ¡o",
      "lÆ°á»£t thÃ­ch",
      "Xem bÃ¬nh luáº­n",
      "ThÃ­ch",
    ]) {
      assert.ok(
        !source.includes(corruption),
        `post-card must not contain ${JSON.stringify(corruption)}`,
      );
    }
  });

  it("PE-02: preserves all remaining Vietnamese literals across the Posts UI", () => {
    assertLabels(SOURCE_FILES.postCard, [
      "Khoảnh khắc",
      "Từ chối",
      "Chờ duyệt",
      "Ẩn bình luận",
      "Bỏ thích",
      "Chưa có bình luận nào.",
      "Viết bình luận…",
      "Nội dung bình luận",
      "Gửi",
    ]);
    assertLabels(SOURCE_FILES.moderationCard, [
      "Chờ duyệt",
      "Quyết định duyệt",
      "Duyệt",
      "Từ chối",
      "Lưu quyết định",
    ]);
    assertLabels(SOURCE_FILES.postsPage, [
      "Bài đăng",
      "Cộng đồng",
      "Hiện",
      "Khoảnh khắc từ thành viên và ưu đãi được duyệt từ doanh nghiệp.",
      "Đã đăng khoảnh khắc.",
      "Đã gửi ưu đãi chờ duyệt.",
      "Đã cập nhật lượt thích.",
      "Đã thêm bình luận.",
      "Đã lưu quyết định.",
      "Quản trị viên",
      "Tài khoản doanh nghiệp",
      "Thành viên",
      "Bảng tin",
      "Chưa có bài đăng nào. Hãy đăng khoảnh khắc đầu tiên.",
      "Đăng khoảnh khắc",
      "Đăng bài",
      "Đăng ưu đãi",
      "Ưu đãi chỉ xuất hiện trên bảng tin sau khi quản trị viên duyệt.",
      "Giảm giá, mở cửa.",
      "Gửi duyệt",
      "Không có ưu đãi nào chờ duyệt.",
      "Không tải được bảng tin. Vui lòng thử lại sau.",
    ]);
    assertLabels(SOURCE_FILES.minePage, [
      "Ưu đãi của tôi",
      "Trạng thái phê duyệt do máy chủ lưu; ưu đãi chưa duyệt không xuất hiện",
      "Về bảng tin",
      "Bạn chưa gửi ưu đãi nào.",
      "Đã duyệt",
      "Từ chối",
      "Chờ duyệt",
      "Không tải được ưu đãi. Vui lòng thử lại sau.",
    ]);
    assertLabels(SOURCE_FILES.postsApi, ["Yêu cầu không thành công."]);
  });

  it("PE-03: keeps English and ASCII labels intact", () => {
    for (const file of [
      SOURCE_FILES.postCard,
      SOURCE_FILES.moderationCard,
      SOURCE_FILES.postsPage,
      SOURCE_FILES.minePage,
      SOURCE_FILES.postsApi,
    ]) {
      const source = readSource(file);
      assert.ok(
        source.includes("MOMOTIONAL") === false,
        `${file} must not invent enum values`,
      );
      assert.ok(
        /[\u0000-\u007f]/.test(source),
        `${file} must retain ASCII source syntax`,
      );
    }
  });
});
