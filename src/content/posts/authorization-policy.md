---
title: "授權規則變多時，什麼時候該抽成 Policy？"
pubDatetime: 2026-12-25T20:00:00+08:00
description: "policy 回答的是「規則寫在哪」，不是「在哪裡檢查」。說明何時直接寫 if、何時抽成函式、何時整理成 policy，以及切分過頭的代價。"
tags:
  - "軟體架構"
---

這個主題分成三篇：

1. [Controller 與 Service 的職責](/blog/posts/controller-vs-service/)
2. [授權檢查該放 Controller 還是 Service？](/blog/posts/authorization-controller-or-service/)
3. 授權規則變多時，什麼時候該抽成 Policy？（本篇）

我原本以為抽成 policy 是有別於放在 controller 或放在 service 的另一種做法。後來才想通，這是兩個不同的問題：

- **在哪裡檢查**：controller 還是 service，看 service 方法有幾個地方呼叫。
- **規則寫在哪**：直接寫 `if`，還是抽出來。

規則抽成 policy 之後，還是要有人呼叫它，呼叫的人一樣是 controller 或 service。

## 哪些規則用得上 policy？

先看一種常見的分法：**檢查的時候要不要先查資料**。

### 粗粒度

- 粗粒度的規則不用查資料就能決定，通常一個 `if` 就夠了。
- 例如「所有訂單列表只有客服能看」，不用查任何一筆訂單，請求一進來就能擋掉：

```ts
// GET /api/orders
if (request.user.role !== "staff") {
  return response.status(403).json({ message: "Forbidden" });
}
```

### 細粒度

- 需要 policy 的多半是細粒度規則，要先查出那筆資料才能決定。
- 例如「客戶只能看自己的訂單」，同樣是客戶，看 123 號可以、看 456 號不行。得先把訂單查出來，看它是誰的：

```ts
// GET /api/orders/:orderId
const order = await this.orderDao.findById(orderId);

const isOwner = order.userId === currentUser.id;
if (currentUser.role !== "staff" && !isOwner) throw new Error("FORBIDDEN");
```

可以參考 [Spring Security 對 request 層與 method 層的比較](https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html)。

## 視情況可以分三種做法

| 情況                               | 做法             |
| ---------------------------------- | ---------------- |
| 簡單、只用一次                     | 直接寫 `if`      |
| 簡單、重複兩三處                   | 抽成一個函式     |
| 條件很多，或同一資源有一堆動作規則 | 整理成 policy 檔 |

下面都用訂單當例子，看規則怎麼一步步長大。

### 直接寫 `if`

「只有客服可以退款」。條件只有一個，也只有退款這個地方會用到：

```ts
async refund(orderId: string, currentUser: User) {
  if (currentUser.role !== "staff") throw new Error("FORBIDDEN");
  // 退款的流程…
}
```

規則和用它的程式放在一起，一眼就看完了。這裡寫在 service，放 controller 也一樣，這篇只談規則怎麼寫。

### 抽成一個函式

「本人或客服可以取消訂單」也很簡單，但取消訂單、批次取消、查詢訂單時回傳的 `canCancel` 都會用到。改的時候漏掉一處，就會出現「按鈕看得到、按下去卻 403」。這時抽成一個函式就夠了：

```ts
const canCancelOrder = (currentUser: User, order: Order) =>
  currentUser.role === "staff" || order.userId === currentUser.id;

// 取消訂單
if (!canCancelOrder(currentUser, order)) throw new Error("FORBIDDEN");

// 批次取消：有一筆不能取消，整批都擋下
if (!orders.every(order => canCancelOrder(currentUser, order))) {
  throw new Error("FORBIDDEN");
}

// 查詢訂單：有權限，而且還沒出貨，前端才顯示取消按鈕
return {
  ...order,
  canCancel: canCancelOrder(currentUser, order) && order.status !== "shipped",
};
```

### 整理成 policy 檔

需求繼續增加：查看、取消、修改收件地址、退款，每個動作能做的人都不太一樣。規則如果散在各個 service 裡，想回答「客服到底能對訂單做什麼」，得翻遍整個專案。集中起來，一眼就能對照。

常見的做法是一種資源一個 policy 檔，每個動作一個方法。很多框架都有類似的概念，例如 [NestJS](https://docs.nestjs.com/security/authorization)。

```text
src/
  policies/
    types.ts
    authorize.ts
    order.policy.ts
    user.policy.ts
  services/
    order.service.ts
```

我的做法是 policy 只回答「可不可以」，不查資料庫，也不丟錯，需要的資料由 service 先查好傳進來：

```ts
// types.ts
export type User = { id: string; role: "customer" | "staff" };
export type Order = { id: string; userId: string; status: "paid" | "shipped" };
export const isStaff = (currentUser: User) => currentUser.role === "staff";
```

```ts
// order.policy.ts
import { isStaff, type User, type Order } from "./types";

const isOwner = (currentUser: User, order: Order) =>
  order.userId === currentUser.id;
const isOwnerOrStaff = (currentUser: User, order: Order) =>
  isStaff(currentUser) || isOwner(currentUser, order);

export const orderPolicy = {
  view: isOwnerOrStaff, // 本人或客服
  cancel: isOwnerOrStaff, // 本人或客服
  updateAddress: isOwner, // 只有本人
  refund: isStaff, // 只有客服
};
```

其他資源照同樣的寫法：

```ts
// user.policy.ts
import { isStaff, type User } from "./types";

export const userPolicy = {
  viewProfile: (currentUser: User, userId: string) =>
    isStaff(currentUser) || currentUser.id === userId,
};
```

不通過時要做什麼，統一寫在一個地方：

```ts
// authorize.ts
export function authorize(allowed: boolean) {
  if (!allowed) throw new Error("FORBIDDEN"); // controller 負責轉成 403
}
```

service 呼叫：

```ts
// order.service.ts
async cancel(orderId: string, currentUser: User) {
  const order = await this.orderDao.findById(orderId);
  if (!order) throw new Error("ORDER_NOT_FOUND");

  authorize(orderPolicy.cancel(currentUser, order)); // 授權：你能不能做
  if (order.status === "shipped") {
    throw new Error("ORDER_ALREADY_SHIPPED"); // 商業規則：現在能不能做
  }
  // 取消訂單的流程…
}
```

前面的退款，這時也改成呼叫 `orderPolicy.refund`。

## 補充：授權和商業規則要分開

授權也來自公司的規定，只是它問的是「誰」，所以和商業規則分開處理。

「客戶只能取消自己的訂單，客服可以取消任何人的」跟**誰**操作有關，是授權，失敗回 `403`。

「已出貨的訂單不能取消」跟誰操作無關，客服也不能取消，是商業規則，留在 service，通常回 `409`。這種不要放進 policy。

## 結論

抽成 policy 是很乾淨的寫法，但規則簡單時，就是過度拆解了。我傾向規則複雜，或同一資源的動作很多時，才採用。

切分本身也有代價。像上面的 `cancel`，要跳 service、policy、`authorize` 三個檔案才看得完條件，很容易漏看其中一層，所以測試涵蓋範圍一定要足。特別是「不該通過」的情況：

```ts
it("客戶不能取消別人的訂單", async () => {
  const currentUser = { id: "9", role: "customer" as const };

  await expect(orderService.cancel("order-1", currentUser)).rejects.toThrow(
    "FORBIDDEN"
  );
});
```

拆分目的是讓程式碼好讀、好改、好維護。如果規則很簡單還硬拆，就是切得太碎，認知負擔反而增加。拆分的邊界應該基於『高內聚』與『語意完整性』，而不是為了拆而拆。

## 參考資料

- [Laravel：Authorization（Policies）](https://laravel.com/docs/authorization)
- [ASP.NET Core：Policy-based authorization](https://learn.microsoft.com/en-us/aspnet/core/security/authorization/policies)
- [NestJS：Authorization](https://docs.nestjs.com/security/authorization)

## 完整可執行範例

上面的範例是片段。下面這個檔案包含 policy、authorize、service 和測試，資料庫和外部套件用假的代替，可以直接執行。需要 Node.js 22.12 以上：

```bash
npm init -y
npm pkg set type=module
npm install -D vitest
npx vitest run
```

<details>
<summary>展開 policy.test.ts</summary>

```ts
import { describe, expect, it, vi } from "vitest";

// ---- types.ts ----
type User = { id: string; role: "customer" | "staff" };
type Order = { id: string; userId: string; status: "paid" | "shipped" };
const isStaff = (currentUser: User) => currentUser.role === "staff";

// ---- order.policy.ts ----
const isOwner = (currentUser: User, order: Order) =>
  order.userId === currentUser.id;
const isOwnerOrStaff = (currentUser: User, order: Order) =>
  isStaff(currentUser) || isOwner(currentUser, order);

const orderPolicy = {
  view: isOwnerOrStaff,
  cancel: isOwnerOrStaff,
  updateAddress: isOwner,
  refund: isStaff,
};

// ---- user.policy.ts ----
const userPolicy = {
  viewProfile: (currentUser: User, userId: string) =>
    isStaff(currentUser) || currentUser.id === userId,
};

// ---- authorize.ts ----
function authorize(allowed: boolean) {
  if (!allowed) throw new Error("FORBIDDEN");
}

// ---- order.service.ts ----
class OrderService {
  constructor(
    private readonly orderDao: {
      findById(id: string): Promise<Order | undefined>;
    }
  ) {}

  async cancel(orderId: string, currentUser: User) {
    const order = await this.orderDao.findById(orderId);
    if (!order) throw new Error("ORDER_NOT_FOUND");

    authorize(orderPolicy.cancel(currentUser, order));
    if (order.status === "shipped") {
      throw new Error("ORDER_ALREADY_SHIPPED");
    }
    return { ...order, status: "cancelled" };
  }
}

// ---- 直接寫 if ----
async function refund(orderId: string, currentUser: User) {
  if (currentUser.role !== "staff") throw new Error("FORBIDDEN");
  return { orderId, status: "refunded" };
}

// ---- 抽成一個函式 ----
const canCancelOrder = (currentUser: User, order: Order) =>
  currentUser.role === "staff" || order.userId === currentUser.id;

function cancelMany(currentUser: User, orders: Order[]) {
  if (!orders.every(order => canCancelOrder(currentUser, order))) {
    throw new Error("FORBIDDEN");
  }
  return orders.map(order => order.id);
}

const getDetail = (currentUser: User, order: Order) => ({
  ...order,
  canCancel: canCancelOrder(currentUser, order) && order.status !== "shipped",
});

// ---- 測試 ----
const orders: Order[] = [
  { id: "order-1", userId: "1", status: "paid" },
  { id: "order-2", userId: "1", status: "shipped" },
];
const orderDao = {
  findById: vi.fn(async (id: string) => orders.find(order => order.id === id)),
};
const orderService = new OrderService(orderDao);
const customer: User = { id: "1", role: "customer" };
const stranger: User = { id: "9", role: "customer" };
const staff: User = { id: "2", role: "staff" };

describe("直接寫 if", () => {
  it("只有客服可以退款", async () => {
    await expect(refund("order-1", customer)).rejects.toThrow("FORBIDDEN");
    await expect(refund("order-1", staff)).resolves.toMatchObject({
      status: "refunded",
    });
  });
});

describe("抽成一個函式", () => {
  it("批次取消混到別人的訂單，整批擋下", () => {
    const others: Order = { id: "order-3", userId: "9", status: "paid" };

    expect(() => cancelMany(customer, [orders[0], others])).toThrow(
      "FORBIDDEN"
    );
    expect(cancelMany(staff, [orders[0], others])).toHaveLength(2);
  });

  it("canCancel 和取消用的是同一條規則", () => {
    expect(getDetail(customer, orders[0]).canCancel).toBe(true);
    expect(getDetail(stranger, orders[0]).canCancel).toBe(false);
  });

  it("已出貨的訂單，本人和客服都看不到取消按鈕", () => {
    expect(getDetail(customer, orders[1]).canCancel).toBe(false);
    expect(getDetail(staff, orders[1]).canCancel).toBe(false);
  });
});

describe("policy：每個動作能做的人不同", () => {
  it("收件地址只有本人能改，退款只有客服能做", () => {
    expect(orderPolicy.updateAddress(customer, orders[0])).toBe(true);
    expect(orderPolicy.updateAddress(staff, orders[0])).toBe(false);
    expect(orderPolicy.refund(customer)).toBe(false);
    expect(orderPolicy.refund(staff)).toBe(true);
  });
});

describe("授權", () => {
  it("客戶不能取消別人的訂單", async () => {
    await expect(orderService.cancel("order-1", stranger)).rejects.toThrow(
      "FORBIDDEN"
    );
  });

  it("客戶可以取消自己還沒出貨的訂單", async () => {
    await expect(
      orderService.cancel("order-1", customer)
    ).resolves.toMatchObject({ status: "cancelled" });
  });

  it("客服可以取消還沒出貨的訂單", async () => {
    await expect(orderService.cancel("order-1", staff)).resolves.toMatchObject({
      status: "cancelled",
    });
  });

  it("別人的訂單和 profile，一般客戶看不到", () => {
    expect(orderPolicy.view(stranger, orders[0])).toBe(false);
    expect(userPolicy.viewProfile(stranger, "1")).toBe(false);
  });
});

describe("商業規則", () => {
  it("已出貨的訂單，本人和客服都不能取消", async () => {
    await expect(orderService.cancel("order-2", customer)).rejects.toThrow(
      "ORDER_ALREADY_SHIPPED"
    );
    await expect(orderService.cancel("order-2", staff)).rejects.toThrow(
      "ORDER_ALREADY_SHIPPED"
    );
  });
});
```

</details>
