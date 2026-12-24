---
title: "controller vs service"
pubDatetime: 2016-03-11T00:00:00+08:00
description: "大家都在談 MVC，但我想先談談更基本的東西，那就是 controller 和 service 的職責，不管寫了幾年的 code，總是會不停看到，應該寫在 se"
tags:
  - "pattern"
---

大家都在談 MVC，但我想先談談更基本的東西，那就是 controller 和 service 的職責，不管寫了幾年的 code，總是會不停看到，應該寫在 service 的邏輯放在 controller 中，應該寫在 controller 的 code 寫在 service 中。

大多數的人都說 controller 就是負責流程控制，service 負責商業邏輯，但什麼是流程控制，什麼是商業邏輯，老實說剛寫個幾年程式哪聽得懂，有些事呢，就是要自己受過折磨，才能深刻體會。

## controller 的責任

controller 的責任主要包含：做基本格式檢查、API 權限檢查、決定 HTTP 回應與接 Error、只傳內容物給 service，並避免在 controller 實作商業邏輯。

### 輸入值格式檢查

確認參數有沒有填、型別對不對、格式合不合理，不需要查資料庫就能判斷的，都屬於這一類。例如：

- `email` 必填、是字串、包含 `@`
- `password` 必填、是字串、長度至少 8 個字
- `quantity` 是正整數（`Number.isInteger(quantity) && quantity > 0`）
- `page`、`limit` 是數字且大於 0，`limit` 不能超過上限（例如 100）
- `orderId` 符合 UUID 格式

### API 權限檢查

呼叫這個 API 的人，有沒有權利做這些行為。例如：

- request header 的 `Authorization`：使用者是否已登入，例如是不是有效的 JWT Token

```http
GET /api/users/1 HTTP/1.1
Host: api.example.com
Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIiwiZXhwIjoxNzY2NTY2ODAwfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c
```

controller 要檢查的是：有沒有帶 `Authorization` header、格式是不是 `Bearer <token>`、簽章是否正確、是否已過期（`exp`）。沒有帶或驗證失敗，回 `401 Unauthorized`。

- `GET /api/users/1`：查詢的 profile 是自己的，還是別人的
- `POST /api/orders/{orderId}/cancel`：雖然訂單是本人的，但不代表本人有權限取消訂單，這可能是只有客服員工才能做的行為

### 決定 HTTP 回應與接 Error

- 決定使用者看到哪種畫面，以及可以得到多少資訊量
- 根據情境回傳不同的頁面（`success_view` 或 `fail_view`），或指定 HTTP response code（例如 400、409、500）
- User table 有非常多欄位，就算 `GET /api/users/1` 成功，response body 也不該回傳 User 的全部欄位，需要過濾掉不必要的資訊（例如密碼雜湊）

```js
create : async(req,res) => {
  try{
    // 略...
    if(product){
      return res.view("success_view");
    }else{
      return res.view("fail_view");
    }
  } catch(e){
    return res.serverError(e);
  }
},

```

### 只傳內容物給 service

呼叫 service 時，只傳內容物（Object Data 或簡單型別值）。除非牽涉到 session、cookie 或 request header 等特定邏輯，否則不應該把整個 `req` 物件直接傳給 service，這樣會讓測試變得困難，也不利於共用（例如未來從 HTTP 改接 Socket 時）。

```js
OrderService.create(req); // (X)
OrderService.create(req.order); // (O)
```

### 避免在 controller 實作商業邏輯

註冊時要檢查 email 有沒有註冊過，這是商業邏輯。controller 直接呼叫 `authService.register(email, password)`，由 `AuthService` 內部去呼叫 `UserService.existsByEmail(email)`，而不是在 controller 裡自己先呼叫 `userService.existsByEmail(email)` 再決定要不要註冊。

### 範例：註冊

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

### 商業邏輯

(e.g. 寄信、訂單計算、與第三方平台溝通…)

```js
getServiceFee: async (user, order) => {
  let isVip = await UserService.isVip(user);
  if (order.paymentTotalAmount > 1000 || isVip) {
    return 0; // 免運
  } else {
    return 70;
  }
};
```

### 範例：註冊

```ts
// UserService：負責與使用者資料相關的查詢／建立（或呼叫 DAO）
class UserService {
  private users = new Set<string>(); // 模擬 DB

  async existsByEmail(email: string): Promise<boolean> {
    return this.users.has(email.toLowerCase());
  }

  async createUser(
    email: string,
    passwordHash: string
  ): Promise<{ id: string; email: string }> {
    const normalized = email.toLowerCase();
    this.users.add(normalized);
    return { id: String(this.users.size), email: normalized };
  }
}

// AuthService：負責註冊流程，內部呼叫 UserService 檢查重複
class AuthService {
  constructor(private readonly userService: UserService) {}

  async register(email: string, password: string) {
    const exists = await this.userService.existsByEmail(email);
    if (exists) {
      throw new Error("EMAIL_ALREADY_REGISTERED");
    }

    const passwordHash = `hashed:${password}`; // 實務上請用 argon2 / bcrypt
    const user = await this.userService.createUser(email, passwordHash);

    return { id: user.id, email: user.email };
  }
}
```

### 建立物件時套用預設值與規則

把輸入資料組成要存進資料庫的物件時，如果過程中有規則（轉換、預設值、查詢），這些規則屬於 service。單純的欄位複製不需要特別抽出來。

```ts
class UserService {
  constructor(
    private readonly userDao: UserDao,
    private readonly roleService: RoleService
  ) {}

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

  async create(user: { email: string; passwordHash: string }) {
    return db.users.create(user);
  }
}

// UserService：呼叫 Dao，並套用商業規則（例如 email 一律轉小寫）
class UserService {
  constructor(private readonly userDao: UserDao) {}

  async existsByEmail(email: string) {
    const user = await this.userDao.findByEmail(email.toLowerCase());
    return user !== null;
  }
}
```

沒有 Dao 的話，就把 `db.users.findOne(...)` 直接寫在 service 裡。

## 這樣做的好處是什麼？

### 職責分明，減少重複的code

如果 controller 跟 service 都要做值的檢查，那不是重工？如果有時候把檢查放在 controller，有時候放在 service，那有沒有哪一天，根本忘了做值的檢查，所以遊戲規則要先講好。

減少重工的部分，可以看看 [Clean Code](http://www.books.com.tw/products/0010579897) 這本書，如果沒看過 Clean code，可以先看看 [Kent Beck的實作模式](http://www.books.com.tw/products/0010611737)，比較薄，而且談的東西，好像都可以馬上運用在工作中，Clean Code 有些例子真的有點太極端，即使了解了，也很難完全實行，而且看完後，你會覺得兩本書提到的理論，有些會相衝突的地方很有趣。

### 易於測試

如果 controller 把 request 當參數傳給 service，那你 service 的測試 code，不就要寫得跟 controller 一樣？(重工) 所以只傳 Object data 跟 簡單型別值，你的測試會比較好寫。再者，並不是只有HTTP一種協定，如果現在變成接 Socket，那 service 不就不能共用。

## 結論

每個 Pattern 都是為了解決一些前輩的問題，而演變而成的，多多讀讀 Pattern 就可以少踩一些雷，多希望我能更早領悟這個道理。
