# Dùng hitl từng bước

Đường đi thường gặp, mỗi bước một lệnh. Change ví dụ là `feat-csv-export` với change key `CSV`, nên task của nó là
`CSV-T1`, `CSV-T2`, …. Thuật ngữ: [CONCEPTS.md](CONCEPTS.md). Mọi tuỳ chọn và chi tiết: [CHANGELOG.md](CHANGELOG.md).
Bản tiếng Anh: [GUIDE.md](GUIDE.md).

Chỉ bạn gõ được `/hitl:setup`, `/hitl:approve`, `/hitl:implement` và `/hitl:sync`; Claude không tự chạy các lệnh này.

## 1. Cài đặt (một lần cho mỗi máy)

1. `claude plugin marketplace add <marketplace-dir>` — thêm marketplace local `thai-hitl`. `<marketplace-dir>` là
   thư mục chứa `.claude-plugin/marketplace.json` (thư mục cha của `hitl/`) trong bản clone repo của bạn.
2. `claude plugin install hitl@thai-hitl` — cài plugin. Mở session mới; gõ `/hitl:` thấy danh sách lệnh là xong.

## 2. Chuẩn bị project (một lần cho mỗi project)

3. `/hitl:setup` — tạo `.hitl/`, dò lệnh test, lint và typecheck, rồi index code. Xác nhận các lệnh nó dò được.
4. `/hitl:overview` — Claude đọc codebase và viết docs của project trong `.hitl/docs/` cho plan và design đọc. Nên làm,
   không bắt buộc.
5. `git add .hitl` — setup đã tạo sẵn `.hitl/.gitignore`, nên cứ commit thư mục này cùng code.

## 3. Mô tả việc mới

6. `/hitl:go người dùng xuất được danh sách đơn hàng ra CSV` — mô tả việc bằng lời thường. Claude in một dòng
   `_Route:_` rồi chạy đúng lệnh: `/hitl:plan` cho một feature, `/hitl:tdd` cho lỗi tái hiện được, `/hitl:tasks quick`
   cho một sửa đổi rất nhỏ, hoặc một note cho change đang mở. Các bước dưới đây đi theo `/hitl:plan`.

## 4. Plan: làm gì và vì sao

7. Mở `.hitl/changes/feat-csv-export/plan-brief.md` — viết câu trả lời ở dòng `>` dưới mỗi câu hỏi, rồi lưu. Dòng
   `_Id:_` cho biết change id và key; muốn đổi thì viết id/key mới vào khối Notes của vòng.
8. `/hitl:plan feat-csv-export` — Claude ghi lại câu trả lời (`→ recorded: …`) và thêm vòng sau vào cuối file. Lặp lại
   bước 7–8 tới khi brief tới `## Close`.

Cách trả lời trong brief:

| bạn viết | tác dụng |
|---|---|
| `Y` dưới một câu hỏi | nhận `_Rec:_` (gợi ý) của câu đó |
| `Y` ở dòng `Accept all recommendations of this round` | nhận `_Rec:_` của mọi câu bạn để trống, trừ câu có `(needs its own Y)` |
| `Y` dưới câu có `(needs its own Y)` | cách duy nhất để nhận câu đó (đổi tên, ghi note sang change khác, đổi spec từ design) |
| `?` hoặc `không biết` | Claude gợi ý câu trả lời và hỏi lại ở vòng sau |
| chữ của bạn | là câu trả lời; một câu hỏi bạn viết sẽ được trả lời (`_Disc:_`) ngay dưới đó |
| `deep CSV-R2` | chỉ ở plan: đào sâu một requirement hay một chủ đề (ví dụ cụ thể, edge case, pre-mortem, …) |
| `done` hoặc `xong` | thôi hỏi, chuyển sang `## Close` |

9. Viết `Y` dưới `Approve the spec? (Y/n)` trong `## Close`, lưu, rồi chạy lại `/hitl:plan feat-csv-export`.

## 5. Design: làm thế nào

10. `/hitl:design feat-csv-export` — Claude viết `design-brief.md`. Trả lời cùng cách; câu nào cũng có `_Rec:_`, nên
    thường chỉ cần `Y` ở dòng accept-all. Chạy lại lệnh sau mỗi vòng, và kết thúc bằng `Y` dưới
    `Approve the design? (Y/n)`. Với change nhỏ, plan bỏ qua design và dòng `_Next:_` của nó chỉ thẳng tới
    `/hitl:tasks`.

## 6. Tasks

11. `/hitl:tasks feat-csv-export` — Claude viết `tasks.md` và `tasks-brief.md`: mỗi task một hàng trong bảng, theo thứ
    tự làm, kèm risk và lane, người viết (owner) và số test.
12. Đọc bảng. Viết thay đổi vào `## Notes` (hoặc sửa `tasks.md`), viết `Y` dưới `## Approve? (needs its own Y)`, lưu,
    rồi chạy lại `/hitl:tasks feat-csv-export`. Bộ task không đổi thì Claude in `✅ Tasks approved.` và lệnh tiếp theo;
    có đổi thì brief có thêm một vòng mới để bạn đọc và duyệt.

## 7. Làm từng task

Task high risk (lý do risk: security, data, concurrency, public API, core path hay một khái niệm domain mới) dừng ở mọi
gate:

13. `/hitl:skeleton CSV-T1` — Claude viết chữ ký hàm, intent docstring, các bước `TODO(impl)` và test stub, chưa có
    logic. Đọc và sửa trong editor.
14. `/hitl:approve CSV-T1` — khoá skeleton.
15. `/hitl:test CSV-T1` — test-author viết test thật; test phải fail trước khi có code.
16. `/hitl:approve CSV-T1 tests` — khoá test.
17. `/hitl:implement CSV-T1` — Claude viết từng hàm `@impl agent` và dừng sau mỗi hàm (`<symbol> green. Continue?`).
    Hàm có `@impl manual` được giao cho bạn: viết xong thì trả lời `done`.
18. `/hitl:review CSV-T1` — các gate tự động cùng các subagent reviewer. Trả lời từng finding cần bạn quyết:
    `accept F-1`, `reject F-2 <lý do>`, `defer F-3`, `amend F-4`, hoặc `fix F-1`.
19. `/hitl:approve CSV-T1 done` — bạn chốt task.

Task low risk đi fast lane:

20. `/hitl:implement CSV-T2` — skeleton, test và code chạy không gate. Sau đó `/hitl:review CSV-T2`; PASS thì task tự
    done.

## 8. Xong change

21. `/hitl:archive feat-csv-export` — Claude cho xem trước phần merge; trả lời `y`. Spec delta được gộp vào living spec
    trong `.hitl/specs/` và change chuyển sang `.hitl/archive/`.
22. Tuỳ chọn: dọn docstring (commit trước; dừng ở gate, "revert" để hoàn tác).
    - `/hitl:tidy feat-csv-export` — chỉ xoá tag hitl của các task đã done, không sửa gì khác.
    - `/hitl:tidy feat-csv-export --args --concise` — thêm khối mô tả tham số và viết lại phần văn xuôi chỉ còn logic; sau đó
      `/hitl:approve feat-csv-export intent`. `--non-args` xoá khối mô tả tham số. Khi đó `INTENT_ARGS` lại cảnh báo với hàm
      có từ 3 tham số, và chỉ lần chạy sau có `--args` mới thêm lại khối này.
    - Thay cho change: tên hàm hoặc class, `--all` (mỗi lần một change), hoặc `--marked` cho các symbol có comment phía
      trên như `# hitl: tidy concise: explain when form is None`.

## Khi có thay đổi

- **Bạn tự sửa code.** Một dòng như `⚠️ HITL: 2 symbols drifted from approved skeleton …` hiện ra. Chạy `/hitl:sync`
  và chọn cho từng mục: accept (duyệt lại), revert, defer, hoặc accept + amend spec.
- **Yêu cầu đổi giữa chừng.** Cứ nói trong chat. Claude hỏi `_Note_ for feat-csv-export, refs …? (Y/n)`; trả lời `y`.
  Note chặn việc duyệt các task nó chạm tới. Khi bạn sẵn sàng:
  1. `/hitl:plan feat-csv-export amend N-1` — chỉ đổi câu chữ thì là một câu hỏi trong chat (`Apply?`); còn lại thì mở
     amend brief `amend-CSV-A1-brief.md`.
  2. Trả lời amend brief, chạy lại `/hitl:plan feat-csv-export amend`, rồi viết `Y` dưới `Approve the amendment?`.
     Claude thêm hoặc sửa các task thực hiện thay đổi đó.
  3. `/hitl:approve feat-csv-export reopen` — chỉ khi Claude yêu cầu: mở khoá test và skeleton mà amendment đã đổi.
     Sau đó làm các task mới như mục 7.
- **Việc mới quá lớn cho change này.** `/hitl:go <việc đó> --before feat-csv-export` plan nó thành một change riêng;
  `feat-csv-export` chờ tới khi change kia được archive.

## Đang ở đâu?

- `/hitl:flow` — các change đang mở, trạng thái task, drift, note đang mở và lệnh tiếp theo (`_Next:_`).
- `/hitl:flow help` — tóm tắt quy trình và nghĩa của từng nhãn (`_Rec:_`, `_Stop:_`, …).
- `?` ở bất kỳ gate nào trong chat — Claude giải thích lại bằng lời đơn giản rồi hỏi lại đúng câu đó.

## Giao việc

- `/hitl:implement CSV-T1 --lane fast` — chạy một task high risk không gate rồi review kết quả. Chỉ bạn gõ được lệnh này.
- `/hitl:implement --feature feat-csv-export --lane fast` — build cả change, rồi review một report gộp.
- `@notest` — nói với Claude "`formatRow` không cần test". Claude gắn tag `@notest` cho hàm đó; nếu skeleton đã khoá thì
  duyệt lại hàm đó bằng `/hitl:approve CSV-T1 skeleton formatRow`. Claude không bao giờ tự thêm tag này.
- `@impl manual` — viết "tôi tự viết `parseFilter`" vào Notes của tasks brief. Claude viết stub cho hàm đó và giao nó
  cho bạn ở `/hitl:implement`; Claude không bao giờ viết thân hàm đó.
