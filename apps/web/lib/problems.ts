/**
 * Turns an API problem into a sentence for the user.
 *
 * The API documents that clients must branch on the stable `type` or `code`,
 * never on the human-readable `detail` (every contract repeats it), so the
 * messages live here, keyed by code. `detail` is only a last resort, for a
 * problem this table does not know yet.
 */

export interface ProblemLike {
  readonly status: number;
  readonly code: string;
  readonly detail?: string | null;
  readonly body?: Record<string, unknown>;
}

const MESSAGES: Record<string, string> = {
  // Auth
  INVALID_CREDENTIALS: "Email hoặc mật khẩu không đúng.",
  EMAIL_TAKEN: "Email này đã có tài khoản.",
  INVALID_ACCESS_TOKEN: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.",
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.",

  // Places
  INVALID_SEARCH_FILTER: "Bộ lọc chưa hợp lệ.",
  PLACE_NOT_FOUND: "Không tìm thấy địa điểm này.",

  // Problem reports
  INVALID_CATEGORY: "Loại vấn đề không hợp lệ.",
  INVALID_DETAIL: "Mô tả vấn đề cần từ 1 đến 1000 ký tự.",
  INVALID_PLACE_ID: "Mã địa điểm không hợp lệ.",
  INVALID_RUN_ID: "Mã lượt chạy không hợp lệ.",

  // Groups and invites
  GROUP_NOT_FOUND: "Không tìm thấy nhóm, hoặc bạn không còn là thành viên.",
  INVITE_NOT_FOUND: "Link mời không hợp lệ, đã hết hạn hoặc đã bị thu hồi.",
  OWNER_ONLY: "Chỉ chủ nhóm mới làm được việc này.",
  CAP_FORBIDDEN: "Bạn chỉ đặt được mức chi cho chính mình.",
  OWNER_MUST_TRANSFER: "Chủ nhóm không thể rời nhóm.",

  // Plan lifecycle
  PLAN_NOT_FOUND: "Không tìm thấy lịch trình này.",
  INVALID_PLAN_ID: "Mã lịch trình không hợp lệ.",
  PLAN_REVISION_CONFLICT:
    "Lịch trình đã thay đổi ở nơi khác. Hãy mở lại và xem lại bản mới nhất.",
  PLAN_STATE_CONFLICT:
    "Lịch trình không còn ở trạng thái cho phép thao tác này.",
  PLAN_VALIDATION_FAILED:
    "Lịch trình chưa vượt qua kiểm tra. Xem chi tiết bên dưới.",
  BUDGET_EXCEEDED:
    "Lịch trình vượt ngân sách nhóm hoặc mức chi của thành viên.",
  PRECONDITION_REQUIRED: "Thiếu điều kiện If-Match. Hãy tải lại trang.",
  INVALID_IF_MATCH: "Phiên bản lịch trình không hợp lệ. Hãy tải lại trang.",
  IDEMPOTENCY_KEY_REUSED:
    "Yêu cầu này đã được gửi với nội dung khác. Hãy thử lại từ đầu.",
  IDEMPOTENCY_REQUEST_IN_PROGRESS:
    "Yêu cầu trước đang được xử lý. Hãy thử lại sau giây lát.",
  INVALID_IDEMPOTENCY_KEY: "Mã chống gửi trùng không hợp lệ. Hãy thử lại.",
  UNSUPPORTED_MEDIA_TYPE: "Định dạng dữ liệu gửi lên không được hỗ trợ.",

  WEATHER_PROVIDER_UNAVAILABLE:
    "Dịch vụ dự báo thời tiết đang gián đoạn nên chưa kiểm tra được mưa. Chưa có gì được lưu; hãy thử lại sau ít phút.",

  // Agent
  AGENT_RUN_FAILED:
    "Agent không chạy được lần này. Kiểm tra cấu hình rồi thử lại.",
  INVALID_PROMPT: "Mô tả chuyến đi cần từ 1 đến 2000 ký tự.",
  INVALID_DATE: "Ngày đi không hợp lệ.",
  INVALID_GROUP_ID: "Mã nhóm không hợp lệ.",
  UNKNOWN_FIELD: "Yêu cầu có trường không được hỗ trợ.",
  INVALID_REQUEST_BODY: "Dữ liệu gửi lên chưa hợp lệ.",
  INVALID_SCHEDULE: "Lịch trình chưa đúng cấu trúc.",

  INVALID_AMOUNT: "Ngân sách phải là số nguyên VND, không âm.",
  INVALID_HOURS: "Khung giờ không hợp lệ: giờ kết thúc phải sau giờ bắt đầu.",
  DURABLE_LEDGER_UNAVAILABLE:
    "Hệ thống tạm thời chưa nhận được yêu cầu lập lịch. Hãy thử lại sau.",

  // Candidate shortlist
  SHORTLIST_NOT_FOUND: "Không tìm thấy danh sách địa điểm này.",
  SHORTLIST_INVALID:
    "Danh sách địa điểm chưa hợp lệ: cần từ 8 đến 12 địa điểm có đủ điểm và lý do cho từng thành viên.",
  SHORTLIST_COLLECTION_FAILED:
    "Chưa thu thập đủ địa điểm trong giới hạn cho phép. Hãy tạo một yêu cầu mới.",
  SHORTLIST_VERSION_CONFLICT:
    "Danh sách đã thay đổi ở nơi khác. Hãy tải lại và xem bản mới nhất.",
  SHORTLIST_STATE_CONFLICT:
    "Danh sách không còn ở trạng thái cho phép thao tác này.",
  SHORTLIST_ALREADY_CONFIRMED: "Danh sách này đã được xác nhận trước đó.",
  SHORTLIST_NOT_CONFIRMED: "Hãy xác nhận danh sách trước khi tạo lịch trình.",
  INVALID_SHORTLIST_OPERATION:
    "Thao tác trên danh sách không hợp lệ. Hãy tải lại trang.",
  SCHEDULE_NOT_GENERATED: "Lịch trình chưa được tạo.",
  SCHEDULE_ALREADY_GENERATED: "Lịch trình của danh sách này đã được tạo.",
  SCHEDULE_GENERATION_FAILED:
    "Chưa tạo được lịch trình từ danh sách đã xác nhận.",

  // Transport
  HTTP_ERROR: "Không kết nối được tới máy chủ.",
};

/** A Vietnamese sentence for a problem, never the raw backend text. */
export function messageForProblem(problem: ProblemLike): string {
  const known = MESSAGES[problem.code];

  if (known !== undefined) {
    return known;
  }

  if (problem.status === 401) {
    return MESSAGES.UNAUTHENTICATED!;
  }

  if (problem.status === 403) {
    return "Bạn không có quyền thực hiện việc này.";
  }

  if (problem.status === 404) {
    return "Không tìm thấy nội dung này.";
  }

  if (problem.status === 409) {
    return "Dữ liệu vừa thay đổi ở nơi khác. Hãy tải lại và thử lại.";
  }

  if (problem.status === 412) {
    return MESSAGES.PLAN_REVISION_CONFLICT!;
  }

  if (problem.status === 428) {
    return MESSAGES.PRECONDITION_REQUIRED!;
  }

  if (problem.status === 429) {
    return "Bạn thao tác quá nhanh. Hãy chờ một lát rồi thử lại.";
  }

  if (problem.status >= 500) {
    return "Máy chủ gặp lỗi. Hãy thử lại sau.";
  }

  // The backend's `detail` is English and may describe an internal state, so
  // it is never shown to a Vietnamese reader: the status alone decides the
  // sentence. The original text stays on the error for a developer to read.
  return "Yêu cầu không được xử lý. Hãy kiểm tra lại dữ liệu và thử lại.";
}

/**
 * The validator violations of a `422`, as `{ code, path, message }` entries.
 *
 * They are extension members of the problem body, and each contract asks the
 * client to show them to the user, so they are read here once instead of in
 * every page.
 */
export interface ViolationView {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export function violationsOf(body: Record<string, unknown>): ViolationView[] {
  const raw = body.violations;

  if (!Array.isArray(raw)) {
    return [];
  }

  return raw.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) {
      return [];
    }

    const { code, path, message } = entry as Record<string, unknown>;

    return [
      {
        code: typeof code === "string" ? code : "UNKNOWN",
        path: typeof path === "string" ? path : "",
        message: typeof message === "string" ? message : "",
      },
    ];
  });
}
