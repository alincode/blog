---
title: "Controller 與 Service 的職責：程式碼該放哪一層？"
pubDatetime: 2016-03-11T00:00:00+08:00
modDatetime: 2026-12-24T20:00:00+08:00
description: "說明 controller 與 service 各自的責任：controller 負責格式檢查、認證與 HTTP 回應，service 負責商業規則與資料庫存取，並以註冊為例，說明這樣分層對重用與測試的好處。"
tags:
  - "軟體架構"
---

> 這是一篇舊文重寫。我的 Blog 已經砍掉重練，我刪掉了大量的過時文章，將覺得還有價值的文章重寫了一次，這篇是其中之一。

這個主題分成三篇：

1. Controller 與 Service 的職責（本篇）
2. [授權檢查該放 Controller 還是 Service？](/blog/posts/authorization-controller-or-service/)
3. [授權規則變多時，什麼時候該抽成 Policy？](/blog/posts/authorization-policy/)

controller 和 service 的職責，是最基本、卻也最容易搞混的分層。不管寫了幾年的 code，總是會看到應該寫在 service 的邏輯放在 controller 中，或是應該寫在 controller 的 code 寫在 service 裡。

大多數的人都說 controller 就是負責流程控制，service 負責商業邏輯，但什麼是流程控制，什麼是商業邏輯，老實說剛寫個幾年程式哪聽得懂，有些事呢，就是要自己受過折磨，才能深刻體會。

## controller 的責任

controller 的責任主要包含：做基本格式檢查、認證、決定 HTTP 回應與接 Error、只傳內容物給 service，並避免在 controller 實作商業邏輯。

### 輸入值格式檢查

確認參數有沒有填、型別對不對、格式合不合理，不需要查資料庫就能判斷的，都屬於這一類。例如：

- `email` 必填、是字串、包含 `@`
- `password` 必填、是字串、長度至少 8 個字
- `quantity` 是正整數（`Number.isInteger(quantity) && quantity > 0`）
- `page`、`limit` 是數字且大於 0，`limit` 不能超過上限（例如 100）
- `orderId` 符合 UUID 格式

格式檢查跟入口有關，email 從 Socket 進來一樣要檢查。有多個入口時，可以把格式規則抽成共用的 schema，各入口自己呼叫。

以下用 [Zod](https://zod.dev/) 示範，HTTP 和 Socket 共用同一份 `registerSchema`（為了聚焦格式檢查，這裡省略接 Error）：

```ts
import { z } from "zod";

// 格式規則只寫一次
const registerSchema = z.object({
  email: z.string().includes("@"),
  password: z.string().min(8),
});
const INVALID_FORMAT = "Invalid email or password format";

// HTTP controller
async register(request: any, response: any) {
  const result = registerSchema.safeParse(request.body);
  if (!result.success) {
    return response.status(400).json({ message: INVALID_FORMAT });
  }

  const { email, password } = result.data;
  const created = await this.authService.register(email, password);
  return response.status(201).json({ data: created });
}

// Socket gateway
async onRegister(socket: any, payload: unknown) {
  const result = registerSchema.safeParse(payload);
  if (!result.success) return socket.emit("error", INVALID_FORMAT);

  const { email, password } = result.data;
  const created = await this.authService.register(email, password);
  socket.emit("registered", created);
}
```

### API 認證檢查

確認呼叫這個 API 的人是誰，也就是使用者是否已登入，例如是不是有效的 JWT Token。token 放在 request header 的 `Authorization`：

```http
GET /api/users/1 HTTP/1.1
Host: api.example.com
Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIiwiZXhwIjoxNzY2NTY2ODAwfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c
```

這一步通常寫成 controller 之前的 middleware，要檢查的是：有沒有帶 `Authorization` header、格式是不是 `Bearer <token>`、簽章是否正確、是否已過期（`exp`）。沒有帶或驗證失敗，回 `401 Unauthorized`。

驗證通過後，就知道「目前是誰」（例如 `request.user`）。

middleware 不是 controller，它是請求進到 controller 之前先執行的函式。通過就呼叫 `next()` 交給下一步；不通過就直接回應，controller 完全不會執行。本文把兩者放在一起講，是因為它們都屬於 HTTP 入口，處理的都是跟 request、response 有關的事。以 Express 為例：

```ts
// middleware：只做認證
function authenticate(request: any, response: any, next: () => void) {
  try {
    const token = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    request.user = verifyToken(token); // 檢查簽章和有沒有過期
    next();
  } catch {
    response.status(401).end();
  }
}

// 路由：先經過 middleware，通過才到 controller
router.get("/api/users/:id", authenticate, (request, response) =>
  userController.getUser(request, response)
);
```

### 決定 HTTP 回應與接 Error

- 決定使用者看到哪種畫面，以及可以得到多少資訊量
- 根據情境回傳不同的頁面（`success_view` 或 `fail_view`），或指定 HTTP response code（例如 400、403、404、409、500）
- User table 有非常多欄位，就算 `GET /api/users/1` 成功，response body 也不該回傳 User 的全部欄位，需要過濾掉不必要的資訊（例如密碼雜湊）

```ts
async getUser(request: any, response: any) {
  try {
    const user = await this.userService.getById(request.params.id);
    if (!user) {
      return response.status(404).json({ message: "User not found" });
    }

    // 只回傳需要的欄位，不回傳 passwordHash
    const { id, email, username } = user;
    return response.status(200).json({ data: { id, email, username } });
  } catch (error) {
    return response.status(500).json({ message: "Internal server error" });
  }
}
```

### 只傳內容物給 service

呼叫 service 時，只傳內容物（Object Data 或簡單型別值）。牽涉到 session、cookie 或 request header 等特定邏輯，應該要把需要的內容物拿出來再傳給 service，否則這樣會讓測試變得困難，也不利於共用（例如未來從 HTTP 改接 Socket 時）。

```ts
OrderService.create(request); // (X)
OrderService.create(request.order); // (O)
```

### 避免在 controller 實作商業邏輯

註冊時要檢查 email 有沒有註冊過，這是商業邏輯。controller 直接呼叫 `authService.register(email, password)`，由 `AuthService` 內部去呼叫 `UserService.existsByEmail(email)`，而不是在 controller 裡自己先呼叫 `userService.existsByEmail(email)` 再決定要不要註冊。

### 範例：註冊（controller）

```ts
// AuthController：做基本格式檢查、只傳內容物給 service、決定 HTTP 回應與接 Error
class AuthController {
  constructor(private readonly authService: AuthService) {}

  async register(request: any, response: any) {
    const { email, password } = request.body ?? {};

    // 格式檢查（有沒有填、型別、基本格式）
    if (
      typeof email !== "string" ||
      !email.includes("@") ||
      typeof password !== "string" ||
      password.length < 8
    ) {
      return response
        .status(400)
        .json({ message: "Invalid email or password format" });
    }

    try {
      // 只傳 email、password，不傳 request
      const created = await this.authService.register(email, password);
      return response.status(201).json({ data: created });
    } catch (error: any) {
      if (error?.message === "EMAIL_ALREADY_REGISTERED") {
        return response
          .status(409)
          .json({ message: "Email already registered" });
      }
      return response.status(500).json({ message: "Internal server error" });
    }
  }
}
```

## service 的責任

service 的責任主要包含：商業邏輯、建立物件時套用預設值與規則，以及與資料庫溝通。

### 商業邏輯

商業邏輯，指的是「就算沒有這套系統，這家公司本來就要遵守的規則」。滿 1000 元免運、VIP 有折扣、庫存不足不能下單、已出貨的訂單不能取消、訂單成立要寄通知信，這些是公司的商業決定，不是技術決定。

常見的商業邏輯有幾類：

- 計算：運費、折扣、稅金、點數回饋、訂單總額
- 限制條件：庫存夠不夠、優惠券有沒有過期、每人限用一次
- 與外部溝通：寄信、推播、呼叫金流或物流平台

最簡單的例子是運費：

```ts
async getShippingFee(user: User, order: Order) {
  const isVip = await this.userService.isVip(user);
  if (order.paymentTotalAmount >= 1000 || isVip) {
    return 0; // 免運
  }
  return 70;
}
```

### 建立物件時套用預設值與規則

把輸入資料組成要存進資料庫的物件時，如果過程中有規則（轉換、預設值、查詢），這些規則屬於 service。

```ts
class UserService {
  constructor(private readonly roleService: RoleService) {}

  async buildNewUser(params: NewUserParams, source: "member" | "admin") {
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

  async createUser(params: NewUserParams, source: "member" | "admin") {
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

    const user = await this.userService.createUser(
      { email, password },
      "member"
    );
    return { id: user.id, email: user.email };
  }
}
```

## 這樣做的好處是什麼？

### 職責分明，規則只放一個地方

認證和格式檢查放在 controller，商業規則放在 service，各做一次，不重複也不遺漏。

如果 controller 跟 service 都在做值的檢查，就是重工。如果沒講好由誰做，則可能兩邊都以為對方做了，結果根本沒人檢查。所以遊戲規則要先講好。

### 易於測試

把 request 物件留在 controller 層級，寫 service 和 controller 的測試時，都會簡單很多。以下測試使用 Vitest，`vi.fn()` 是建立假的函式；如果你用的是 Jest，把 `vi` 換成 `jest` 即可。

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
  const response: any = {};
  response.status = vi.fn().mockReturnValue(response);
  response.json = vi.fn().mockReturnValue(response);
  return response;
};

describe("AuthController.register", () => {
  it("email 格式錯誤時回 400，而且不會呼叫 service", async () => {
    const authService = { register: vi.fn() };
    const controller = new AuthController(authService as any);
    const response = createMockResponse();

    await controller.register(
      { body: { email: "not-an-email", password: "12345678" } },
      response
    );

    expect(response.status).toHaveBeenCalledWith(400);
    expect(authService.register).not.toHaveBeenCalled();
  });
});
```

### 換傳輸協定不用重寫

HTTP 只是其中一種傳輸協定。不把 request 傳給 service，那改接 Socket 時就可以直接共用。

## 完整可執行範例

上面的範例是片段。下面這個檔案包含註冊的 controller、service、Dao 和測試，資料庫和外部套件用假的代替，可以直接執行。需要 Node.js 22.12 以上：

```bash
npm init -y
npm pkg set type=module
npm install zod
npm install -D vitest
npx vitest run
```

<details>
<summary>展開 register.test.ts</summary>

```ts
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

// ---- 假的資料庫與外部函式（實際專案換成你的 ORM 和雜湊套件） ----
type NewUserParams = {
  email: string;
  password: string;
  username?: string;
  subscription?: boolean;
};
type NewUser = {
  email: string;
  username: string;
  passwordHash: string;
  roleId: string;
  subscription: boolean;
};
type User = NewUser & { id: string };

const users: User[] = [];
const db = {
  users: {
    async findOne({ where }: { where: { email: string } }) {
      return users.find(user => user.email === where.email) ?? null;
    },
    async create(newUser: NewUser) {
      const user = { id: String(users.length + 1), ...newUser };
      users.push(user);
      return user;
    },
  },
};
const hashPassword = async (password: string) => `hashed:${password}`;

// ---- Dao 與 service ----
class UserDao {
  async findByEmail(email: string) {
    return db.users.findOne({ where: { email } });
  }

  async create(user: NewUser) {
    return db.users.create(user);
  }
}

class RoleService {
  async getDefaultRole(source: "member" | "admin") {
    return { id: `${source}-role` };
  }
}

class UserService {
  constructor(
    private readonly userDao: UserDao,
    private readonly roleService: RoleService
  ) {}

  async existsByEmail(email: string) {
    const user = await this.userDao.findByEmail(email.toLowerCase());
    return user !== null;
  }

  async buildNewUser(params: NewUserParams, source: "member" | "admin") {
    const email = params.email.toLowerCase();
    const role = await this.roleService.getDefaultRole(source);

    return {
      email,
      username: params.username ?? email.split("@")[0],
      passwordHash: await hashPassword(params.password),
      roleId: role.id,
      subscription: params.subscription ?? false,
    };
  }

  async createUser(params: NewUserParams, source: "member" | "admin") {
    const newUser = await this.buildNewUser(params, source);
    return this.userDao.create(newUser);
  }
}

class AuthService {
  constructor(private readonly userService: UserService) {}

  async register(email: string, password: string) {
    const exists = await this.userService.existsByEmail(email);
    if (exists) {
      throw new Error("EMAIL_ALREADY_REGISTERED");
    }

    const user = await this.userService.createUser(
      { email, password },
      "member"
    );
    return { id: user.id, email: user.email };
  }
}

// ---- middleware ----
// 假的 token 驗證（實際專案換成 JWT 套件）
function verifyToken(token?: string) {
  if (token !== "valid-token") throw new Error("INVALID_TOKEN");
  return { id: "1" };
}

function authenticate(request: any, response: any, next: () => void) {
  try {
    const token = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    request.user = verifyToken(token); // 檢查簽章和有沒有過期
    next();
  } catch {
    response.status(401).end();
  }
}

// ---- controller ----
class AuthController {
  constructor(private readonly authService: AuthService) {}

  async register(request: any, response: any) {
    const { email, password } = request.body ?? {};

    if (
      typeof email !== "string" ||
      !email.includes("@") ||
      typeof password !== "string" ||
      password.length < 8
    ) {
      return response
        .status(400)
        .json({ message: "Invalid email or password format" });
    }

    try {
      const created = await this.authService.register(email, password);
      return response.status(201).json({ data: created });
    } catch (error: any) {
      if (error?.message === "EMAIL_ALREADY_REGISTERED") {
        return response
          .status(409)
          .json({ message: "Email already registered" });
      }
      return response.status(500).json({ message: "Internal server error" });
    }
  }
}

// ---- 多個入口共用格式規則 ----
// 格式規則只寫一次
const registerSchema = z.object({
  email: z.string().includes("@"),
  password: z.string().min(8),
});
const INVALID_FORMAT = "Invalid email or password format";

class SchemaAuthController {
  constructor(private readonly authService: AuthService) {}

  async register(request: any, response: any) {
    const result = registerSchema.safeParse(request.body);
    if (!result.success) {
      return response.status(400).json({ message: INVALID_FORMAT });
    }

    const { email, password } = result.data;
    const created = await this.authService.register(email, password);
    return response.status(201).json({ data: created });
  }
}

class AuthGateway {
  constructor(private readonly authService: AuthService) {}

  async onRegister(socket: any, payload: unknown) {
    const result = registerSchema.safeParse(payload);
    if (!result.success) return socket.emit("error", INVALID_FORMAT);

    const { email, password } = result.data;
    const created = await this.authService.register(email, password);
    socket.emit("registered", created);
  }
}

// ---- 測試 ----
const createMockResponse = () => {
  const response: any = {};
  response.status = vi.fn().mockReturnValue(response);
  response.json = vi.fn().mockReturnValue(response);
  response.end = vi.fn().mockReturnValue(response);
  return response;
};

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

describe("AuthController.register", () => {
  it("email 格式錯誤時回 400，而且不會呼叫 service", async () => {
    const authService = { register: vi.fn() };
    const controller = new AuthController(authService as any);
    const response = createMockResponse();

    await controller.register(
      { body: { email: "not-an-email", password: "12345678" } },
      response
    );

    expect(response.status).toHaveBeenCalledWith(400);
    expect(authService.register).not.toHaveBeenCalled();
  });

  it("第一次註冊回 201，同一個 email 再註冊回 409", async () => {
    const userService = new UserService(new UserDao(), new RoleService());
    const controller = new AuthController(new AuthService(userService));
    const request = { body: { email: "A@example.com", password: "12345678" } };

    const first = createMockResponse();
    await controller.register(request, first);
    expect(first.status).toHaveBeenCalledWith(201);

    const second = createMockResponse();
    await controller.register(request, second);
    expect(second.status).toHaveBeenCalledWith(409);
  });
});

describe("共用 registerSchema", () => {
  const invalid = { email: "not-an-email", password: "12345678" };

  it("HTTP 格式錯誤時回 400", async () => {
    const authService = { register: vi.fn() };
    const controller = new SchemaAuthController(authService as any);
    const response = createMockResponse();

    await controller.register({ body: invalid }, response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(authService.register).not.toHaveBeenCalled();
  });

  it("Socket 格式錯誤時送出 error", async () => {
    const authService = { register: vi.fn() };
    const gateway = new AuthGateway(authService as any);
    const socket = { emit: vi.fn() };

    await gateway.onRegister(socket, invalid);

    expect(socket.emit).toHaveBeenCalledWith("error", INVALID_FORMAT);
    expect(authService.register).not.toHaveBeenCalled();
  });

  it("格式正確時兩個入口都呼叫 service", async () => {
    const authService = { register: vi.fn().mockResolvedValue({ id: "1" }) };
    const valid = { email: "b@example.com", password: "12345678" };

    await new SchemaAuthController(authService as any).register(
      { body: valid },
      createMockResponse()
    );
    await new AuthGateway(authService as any).onRegister(
      { emit: vi.fn() },
      valid
    );

    expect(authService.register).toHaveBeenCalledTimes(2);
  });
});

describe("authenticate middleware", () => {
  it("沒帶 token 回 401，不會往下走", () => {
    const response = createMockResponse();
    const next = vi.fn();

    authenticate({ headers: {} }, response, next);

    expect(response.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("token 正確就設定 request.user，並呼叫 next", () => {
    const request: any = { headers: { authorization: "Bearer valid-token" } };
    const next = vi.fn();

    authenticate(request, createMockResponse(), next);

    expect(request.user).toEqual({ id: "1" });
    expect(next).toHaveBeenCalled();
  });
});
```

</details>

## 結論

判斷程式該放哪裡，我現在會問自己：

- 跟入口有關的（格式檢查、認證、回應格式與 status code），放 controller。
- 跟入口無關的（商業規則、資料庫存取、物件生成），放 service。
- 授權：原則上 service 方法只有一個地方呼叫就放 controller，有多個地方呼叫就放 service。

每個 Pattern 都是前輩為了解決問題而演變出來的，多讀一些，就可以少踩一些雷。多希望我能更早領悟這個道理。

## 延伸閱讀

想了解更多，可以看看 [Clean Code](http://www.books.com.tw/products/0010579897)。如果覺得 Clean Code 太厚，可以先看比較薄的 [Kent Beck 的實作模式](http://www.books.com.tw/products/0010611737)，裡面談的東西好像都可以馬上運用在工作中。
