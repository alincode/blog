---
title: "Controller 與 Service 的職責：程式碼該放哪一層？"
pubDatetime: 2016-03-11T00:00:00+08:00
modDatetime: 2026-12-24T19:30:00+08:00
description: "說明 controller 與 service 各自的責任：controller 負責格式檢查、認證與 HTTP 回應，service 負責授權、商業規則與資料庫存取，並以註冊與聊天室為例，說明這樣分層對重用與測試的好處。"
tags:
  - "後端"
  - "軟體架構"
---

> 這是一篇舊文重寫。我的 Blog 已經砍掉重練，我刪掉了大量的過時文章，將覺得還有價值的文章重寫了一次，這篇是其中之一。

controller 和 service 的職責，是最基本、卻也最容易搞混的分層。不管寫了幾年的 code，總是會看到應該寫在 service 的邏輯放在 controller 中，或是應該寫在 controller 的 code 寫在 service 裡。

大多數的人都說 controller 就是負責流程控制，service 負責商業邏輯，但什麼是流程控制，什麼是商業邏輯，老實說剛寫個幾年程式哪聽得懂，有些事呢，就是要自己受過折磨，才能深刻體會。

## controller 的責任

controller 的責任主要包含：做基本格式檢查、認證、簡單的存取檢查（留 controller 或 middleware）、決定 HTTP 回應與接 Error、只傳內容物給 service，並避免在 controller 實作商業邏輯。

### 輸入值格式檢查

確認參數有沒有填、型別對不對、格式合不合理，不需要查資料庫就能判斷的，都屬於這一類。例如：

- `email` 必填、是字串、包含 `@`
- `password` 必填、是字串、長度至少 8 個字
- `quantity` 是正整數（`Number.isInteger(quantity) && quantity > 0`）
- `page`、`limit` 是數字且大於 0，`limit` 不能超過上限（例如 100）
- `orderId` 符合 UUID 格式

### API 認證檢查

確認呼叫這個 API 的人是誰，也就是使用者是否已登入，例如是不是有效的 JWT Token。token 放在 request header 的 `Authorization`：

```http
GET /api/users/1 HTTP/1.1
Host: api.example.com
Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIiwiZXhwIjoxNzY2NTY2ODAwfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c
```

controller 要檢查的是：有沒有帶 `Authorization` header、格式是不是 `Bearer <token>`、簽章是否正確、是否已過期（`exp`）。沒有帶或驗證失敗，回 `401 Unauthorized`。

驗證通過後，就知道「目前是誰」（例如 `req.user`）。

### API 存取檢查

確認「這個 API 能被誰呼叫」，例如 `GET /api/users/1` 查詢的 profile 是自己的，還是別人的：

```ts
if (req.user.id !== req.params.id) {
  return res.status(403).json({ message: "Forbidden" });
}
```

這類檢查只需要 token 和 URL 參數就能判斷，不涉及業務規則，所以簡單的存取檢查留在 controller（或 middleware）。

這個做法的取捨是：

- 優點：
  - 符合很多框架的慣例（middleware、guard、policy）
  - 不需要查資料就能擋，早早回 403，service 不用處理這種請求
  - service 可以更乾淨
- 缺點：
  - 規則散在兩層，要靠團隊約定「什麼算存取檢查、什麼算業務授權」，界線是模糊的
  - 規則變複雜時，可以再搬進 service

至於「這個人能不能做這項業務動作」，屬於商業規則，放在 service，見下面「業務授權」。另一種做法是把授權全放 service，見文末的補充。

### 決定 HTTP 回應與接 Error

- 決定使用者看到哪種畫面，以及可以得到多少資訊量
- 根據情境回傳不同的頁面（`success_view` 或 `fail_view`），或指定 HTTP response code（例如 400、403、404、409、500）
- User table 有非常多欄位，就算 `GET /api/users/1` 成功，response body 也不該回傳 User 的全部欄位，需要過濾掉不必要的資訊（例如密碼雜湊）

```ts
async getUser(req: any, res: any) {
  try {
    const user = await this.userService.getById(req.params.id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    // 只回傳需要的欄位，不回傳 passwordHash
    const { id, email, username } = user;
    return res.status(200).json({ data: { id, email, username } });
  } catch (e) {
    return res.status(500).json({ message: "Internal server error" });
  }
}
```

### 只傳內容物給 service

呼叫 service 時，只傳內容物（Object Data 或簡單型別值）。除非牽涉到 session、cookie 或 request header 等特定邏輯，否則不應該把整個 `req` 物件直接傳給 service，這樣會讓測試變得困難，也不利於共用（例如未來從 HTTP 改接 Socket 時）。

```ts
OrderService.create(req); // (X)
OrderService.create(req.order); // (O)
```

### 避免在 controller 實作商業邏輯

註冊時要檢查 email 有沒有註冊過，這是商業邏輯。controller 直接呼叫 `authService.register(email, password)`，由 `AuthService` 內部去呼叫 `UserService.existsByEmail(email)`，而不是在 controller 裡自己先呼叫 `userService.existsByEmail(email)` 再決定要不要註冊。

### 範例：註冊（controller）

```ts
// AuthController：做基本格式檢查、只傳內容物給 service、決定 HTTP 回應與接 Error
class AuthController {
  constructor(private readonly authService: AuthService) {}

  async register(req: any, res: any) {
    const { email, password } = req.body ?? {};

    // 格式檢查（有沒有填、型別、基本格式）
    if (
      typeof email !== "string" ||
      !email.includes("@") ||
      typeof password !== "string" ||
      password.length < 8
    ) {
      return res
        .status(400)
        .json({ message: "Invalid email or password format" });
    }

    try {
      // 只傳 email、password，不傳 req
      const created = await this.authService.register(email, password);
      return res.status(201).json({ data: created });
    } catch (e: any) {
      if (e?.message === "EMAIL_ALREADY_REGISTERED") {
        return res.status(409).json({ message: "Email already registered" });
      }
      return res.status(500).json({ message: "Internal server error" });
    }
  }
}
```

## service 的責任

service 的責任主要包含：商業邏輯、業務授權（誰能做這項業務動作）、建立物件時套用預設值與規則，以及與資料庫溝通。

### 商業邏輯

商業邏輯，指的是「就算沒有這套系統，這家公司本來就要遵守的規則」。滿 1000 元免運、VIP 有折扣、庫存不足不能下單、已出貨的訂單不能取消、訂單成立要寄通知信……這些是公司的商業決定，不是技術決定，換成 App、Socket 或排程來呼叫，規則都不該變。

常見的商業邏輯有幾類：

- 計算：運費、折扣、稅金、點數回饋、訂單總額
- 狀態規則：訂單能不能從「已出貨」改回「待付款」，哪些狀態才能退款
- 限制條件：庫存夠不夠、優惠券有沒有過期、每人限用一次
- 流程編排：下單時要扣庫存、建立訂單、扣款，任何一步失敗就整個復原
- 與外部溝通：寄信、推播、呼叫金流或物流平台

判斷時可以問自己：這條規則，如果換個人（例如產品經理）來決定，會不會改？會的話，多半就是商業邏輯。HTTP status code 怎麼回、欄位長度限制多少，則不屬於這一類。

最簡單的例子是運費：

```ts
async getShippingFee(user: User, order: Order) {
  const isVip = await this.userService.isVip(user);
  if (order.paymentTotalAmount > 1000 || isVip) {
    return 0; // 免運
  }
  return 70;
}
```

#### 把規則寫成不碰資料庫的函式

商業邏輯不一定每一行都要查資料庫。純計算的規則，可以獨立寫成不碰資料庫、不碰網路的函式，輸入什麼、就算出什麼，測試時連假的 Dao 都不用準備：

```ts
type Coupon = { code: string; discountRate: number; expiresAt: Date };

function calculateOrderTotal(
  items: { price: number; quantity: number }[],
  coupon: Coupon | null,
  now: Date
) {
  const subtotal = items.reduce((sum, i) => sum + i.price * i.quantity, 0);

  // 優惠券過期就當作沒有，不報錯
  const rate = coupon && coupon.expiresAt > now ? coupon.discountRate : 0;
  return Math.round(subtotal * (1 - rate));
}
```

連「現在幾點」都用參數傳進來，而不是在函式裡呼叫 `new Date()`，這樣測試「優惠券剛好過期」的情境，就不需要動系統時間。

#### 狀態規則集中管理

訂單狀態能怎麼轉換，是典型的商業規則。如果每個地方都自己寫 `if (order.status === "shipped")`，規則很快就會散落各處、彼此矛盾。把它集中成一張表：

```ts
type OrderStatus = "pending" | "paid" | "shipped" | "cancelled";

const allowedTransitions: Record<OrderStatus, OrderStatus[]> = {
  pending: ["paid", "cancelled"],
  paid: ["shipped", "cancelled"],
  shipped: [], // 出貨後不能取消，要走退貨流程
  cancelled: [],
};

function assertCanTransition(from: OrderStatus, to: OrderStatus) {
  if (!allowedTransitions[from].includes(to)) {
    throw new Error("INVALID_ORDER_STATUS_TRANSITION");
  }
}
```

之後產品說「已付款但還沒出貨的訂單也要能退款」，只需要改這張表。

#### 把流程串起來：下單

service 的工作，是把上面這些規則和資料存取串成一個完整的流程。下單要查庫存、算金額、扣庫存、建立訂單，這幾步必須一起成功或一起失敗，所以放進同一個交易（transaction）裡；寄信這種不能復原的副作用，則等交易成功之後再做：

```ts
class CheckoutService {
  constructor(
    private readonly productDao: ProductDao,
    private readonly orderDao: OrderDao,
    private readonly couponDao: CouponDao,
    private readonly mailer: Mailer,
    private readonly db: Database
  ) {}

  async checkout(
    userId: string,
    cart: { productId: string; quantity: number }[],
    couponCode?: string
  ) {
    const order = await this.db.transaction(async tx => {
      // 1. 庫存檢查與扣除（鎖定資料列，避免兩個人同時買走最後一件）
      const items = [];
      for (const { productId, quantity } of cart) {
        const product = await this.productDao.findByIdForUpdate(tx, productId);
        if (!product || product.stock < quantity) {
          throw new Error("OUT_OF_STOCK");
        }
        await this.productDao.decreaseStock(tx, productId, quantity);
        items.push({ productId, price: product.price, quantity });
      }

      // 2. 套用優惠券、計算金額（純計算，交給前面的函式）
      const coupon = couponCode
        ? await this.couponDao.find(tx, couponCode)
        : null;
      const total = calculateOrderTotal(items, coupon, new Date());

      // 3. 建立訂單
      return this.orderDao.create(tx, {
        userId,
        items,
        total,
        status: "pending",
      });
    });

    // 4. 交易成功後才寄信：信寄出去就收不回來，不能放在交易裡面
    await this.mailer.sendOrderCreated(userId, order.id);
    return order;
  }
}
```

controller 對這一切一無所知，它只需要把 `OUT_OF_STOCK` 轉成 `409`、其他錯誤轉成 `500`。如果哪天要加「滿額送贈品」，只改 service，controller 一行都不用動。

### 業務授權

認證只確認「你是誰」，「你能不能做這項業務動作」是授權，是商業規則的一部分。例如 `POST /api/orders/{orderId}/cancel`：雖然訂單是本人的，但不代表本人有權限取消訂單，這可能是只有客服員工才能做的行為。

這類規則放在 service，而不是 controller。原因是不管請求從 HTTP 還是 Socket 進來，規則都應該一樣，放在 controller 的話，換一種傳輸協定就可能繞過去。

```ts
async cancel(orderId: string, operator: { id: string; role: "customer" | "staff" }) {
  if (operator.role !== "staff") {
    throw new Error("FORBIDDEN"); // controller 負責轉成 403
  }

  const order = await this.orderDao.findById(orderId);
  // 取消訂單的流程…
}
```

### 建立物件時套用預設值與規則

把輸入資料組成要存進資料庫的物件時，如果過程中有規則（轉換、預設值、查詢），這些規則屬於 service。

```ts
class UserService {
  constructor(private readonly roleService: RoleService) {}

  async buildNewUser(params: NewUserParams, source: "web" | "admin") {
    const email = params.email.toLowerCase(); // email 一律轉小寫
    const role = await this.roleService.getDefaultRole(source); // 依註冊來源決定預設角色

    return {
      email,
      username: params.username ?? email.split("@")[0], // 沒填就取 email 前半段
      passwordHash: await hashPassword(params.password), // 密碼一律雜湊
      roleId: role.id,
      subscription: params.subscription ?? false, // 預設不訂閱
    };
  }
}
```

### 與資料庫溝通

如果有 Dao 的架構的話，可以呼叫 Dao 的 method，如果沒有 Dao 的架構，那 Dao 所做的事，就可以在這裡做。

有 Dao 的話，Dao 只負責存取資料，不放任何規則；service 決定「要查什麼、查到之後怎麼辦」。

```ts
// UserDao：只負責與資料庫溝通
class UserDao {
  async findByEmail(email: string) {
    return db.users.findOne({ where: { email } });
  }

  async create(user: NewUser) {
    return db.users.create(user);
  }
}

// UserService：呼叫 Dao，並套用商業規則（例如 email 一律轉小寫）
class UserService {
  constructor(
    private readonly userDao: UserDao,
    private readonly roleService: RoleService
  ) {}

  async existsByEmail(email: string) {
    const user = await this.userDao.findByEmail(email.toLowerCase());
    return user !== null;
  }

  async createUser(params: NewUserParams, source: "web" | "admin") {
    const newUser = await this.buildNewUser(params, source); // 上一節的 buildNewUser
    return this.userDao.create(newUser);
  }
}
```

沒有 Dao 的話，就把 `db.users.findOne(...)` 直接寫在 service 裡。

### 範例：註冊（service）

```ts
// AuthService：負責註冊流程，內部呼叫 UserService
class AuthService {
  constructor(private readonly userService: UserService) {}

  async register(email: string, password: string) {
    const exists = await this.userService.existsByEmail(email);
    if (exists) {
      throw new Error("EMAIL_ALREADY_REGISTERED");
    }

    const user = await this.userService.createUser({ email, password }, "web");
    return { id: user.id, email: user.email };
  }
}
```

## 這樣做的好處是什麼？

### 職責分明，規則只放一個地方

認證、存取檢查和格式檢查放在 controller，業務授權和商業規則放在 service，各做一次，不重複也不遺漏。

如果 controller 跟 service 都在做值的檢查，不但重工，還可能哪天兩邊都以為對方做了，結果根本沒人檢查，所以遊戲規則要先講好。

### 易於測試

把 `req` 物件留在 controller 層級，寫 service 和 controller 的測試時，都會簡單很多。以下測試使用 Vitest，`vi.fn()` 是建立假的函式；如果你用的是 Jest，把 `vi` 換成 `jest` 即可。

service 的測試不需要組出假的 request，直接傳 email 和 password 就好，`UserService` 換成假的：

```ts
describe("AuthService.register", () => {
  it("email 已註冊時丟出 EMAIL_ALREADY_REGISTERED", async () => {
    const userService = {
      existsByEmail: vi.fn().mockResolvedValue(true),
      createUser: vi.fn(),
    };
    const authService = new AuthService(userService as any);

    await expect(
      authService.register("a@example.com", "12345678")
    ).rejects.toThrow("EMAIL_ALREADY_REGISTERED");
    expect(userService.createUser).not.toHaveBeenCalled();
  });
});
```

controller 的測試則把 service 換成假的，只確認格式檢查和 HTTP status code：

```ts
const createMockResponse = () => {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
};

describe("AuthController.register", () => {
  it("email 格式錯誤時回 400，而且不會呼叫 service", async () => {
    const authService = { register: vi.fn() };
    const controller = new AuthController(authService as any);
    const res = createMockResponse();

    await controller.register(
      { body: { email: "not-an-email", password: "12345678" } },
      res
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(authService.register).not.toHaveBeenCalled();
  });
});
```

### 換傳輸協定不用重寫

HTTP 只是其中一種傳輸協定。以聊天室的 `sendMessage` 為例，HTTP 和 Socket 都可以送訊息，兩種傳輸協定的處理方式不同，但「是不是房間成員、存訊息、廣播給房間」是同一件事，由 `chatService` 共用：

```ts
// HTTP controller：POST /api/rooms/:roomId/messages
async sendMessage(req, res) {
  const { text } = req.body;
  if (typeof text !== "string") return res.status(400).end();

  await chatService.sendMessage(req.params.roomId, req.user.id, text);
  return res.status(201).end();
}

// Socket gateway：socket.emit("sendMessage", { roomId, text })
async onSendMessage(socket, { roomId, text }) {
  if (typeof text !== "string") return socket.emit("error", "Invalid text");

  await chatService.sendMessage(roomId, socket.data.userId, text);
}
```

兩種傳輸協定各自檢查格式、決定怎麼回應（HTTP 回 status code，Socket 發 `error` 事件），`chatService.sendMessage` 完全不用改。因為「是不是房間成員」的授權規則在 service 裡，Socket 也不會繞過它。

## 結論

判斷程式該放哪裡，我現在會問自己：

- 跟 HTTP 有關的（格式檢查、認證與 API 存取檢查、回應格式與 status code），放 controller。
- 跟 HTTP 無關的（業務動作的授權、商業規則、資料庫存取、物件生成），放 service。

每個 Pattern 都是前輩為了解決問題而演變出來的，多讀一些，就可以少踩一些雷。多希望我能更早領悟這個道理。

## 補充：授權全放 service

另一種做法是所有授權（包含自己或別人的 profile）都放 service。

以前面的 `GET /api/users/1` 為例，controller 只把「目前使用者」交給 service，不再自己比對 id：

```ts
// controller
const profile = await userService.getProfile(req.params.id, {
  id: req.user.id,
});
```

```ts
// service
async getProfile(id: string, operator: { id: string }) {
  if (operator.id !== id) {
    throw new Error("FORBIDDEN"); // controller 負責轉成 403
  }

  return this.userDao.findById(id);
}
```

- 優點：
  - 規則只有一個地方，不管從 HTTP、Socket 還是排程進來都一致，不會因為少寫某個入口而繞過
  - controller 最單純，只有格式檢查、認證、回應
  - 授權規則可以在 service 層直接單元測試
- 缺點：
  - service 的方法簽章都要多帶「目前使用者」，連單純的 `getProfile(id)` 都要多傳 `operator`
  - 明明只比對 `req.user.id` 和 URL 的 id，卻要進到 service 才擋，被拒絕的請求走比較長的路
  - 「service 不認識 HTTP」的邊界變模糊，operator 從哪來、什麼是 403，容易混在一起

沒有絕對的對錯，重點是團隊要有一致的約定。

## 延伸閱讀

想了解更多，可以看看 [Clean Code](http://www.books.com.tw/products/0010579897)。如果覺得 Clean Code 太厚，可以先看比較薄的 [Kent Beck 的實作模式](http://www.books.com.tw/products/0010611737)，裡面談的東西好像都可以馬上運用在工作中。
