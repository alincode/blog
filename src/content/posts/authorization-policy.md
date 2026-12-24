---
title: "授權規則變多時，什麼時候該抽成 Policy？"
pubDatetime: 2026-12-24T20:00:00+08:00
description: "policy 回答的是「規則寫在哪」，不是「在哪裡檢查」。說明何時直接寫 if、何時抽成函式、何時整理成 policy，以及切分過頭的代價。"
tags:
  - "後端"
  - "軟體架構"
---

這個主題分成三篇：

1. [Controller 與 Service 的職責](/blog/posts/controller-vs-service/)
2. [授權檢查該放 Controller 還是 Service？](/blog/posts/authorization-controller-or-service/)
3. 授權規則變多時，什麼時候該抽成 Policy？（本篇）

## policy 不是第三個檢查位置

我原本以為可以分成三種情境：放 controller、放 service、抽成 policy。後來才想通，這是兩個不同的問題：

- **在哪裡檢查**：controller 還是 service，看有幾個入口。
- **規則寫在哪**：直接寫 `if`，還是抽出來。

規則抽成 policy 之後，還是要有人呼叫它，呼叫的人一樣是 controller 或 service。

## 分三級

| 情況                               | 做法             |
| ---------------------------------- | ---------------- |
| 簡單、只用一次                     | 直接寫 `if`      |
| 簡單、重複兩三處                   | 抽成一個函式     |
| 條件很多，或同一資源有一堆動作規則 | 整理成 policy 檔 |

重複也是抽出來的理由。例如「誰能取消訂單」很簡單，但取消訂單、批次取消、查詢訂單時回傳的 `canCancel` 都會用到。改的時候漏掉一處，就會出現「按鈕看得到、按下去卻 403」。這時抽成一個函式就夠了：

```ts
const canCancelOrder = (operator: Operator) => operator.role === "staff";
```

## 多個 policy 怎麼管理

常見的做法是一種資源一個 policy 檔，每個動作一個方法。很多框架都有類似的概念，例如 [Laravel](https://laravel.com/docs/authorization)、[ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/security/authorization/policies)，Rails 常用 [Pundit](https://github.com/varvet/pundit)。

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

policy 只回答「可不可以」，不查資料庫，也不丟錯：

```ts
// types.ts
export type Operator = { id: string; role: "customer" | "staff" };
export const isStaff = (operator: Operator) => operator.role === "staff";
```

```ts
// order.policy.ts
import { isStaff, type Operator } from "./types";

export const orderPolicy = {
  view: (operator: Operator, order: Order) =>
    isStaff(operator) || order.userId === operator.id,
  cancel: (operator: Operator) => isStaff(operator),
};
```

```ts
// user.policy.ts
import { isStaff, type Operator } from "./types";

export const userPolicy = {
  viewProfile: (operator: Operator, userId: string) =>
    isStaff(operator) || operator.id === userId,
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
async cancel(orderId: string, operator: Operator) {
  authorize(orderPolicy.cancel(operator)); // 授權：你能不能做

  const order = await this.orderDao.findById(orderId);
  if (!order) throw new Error("ORDER_NOT_FOUND");
  if (order.status === "shipped") {
    throw new Error("ORDER_ALREADY_SHIPPED"); // 商業規則：現在能不能做
  }
  // 取消訂單的流程…
}
```

## 授權和商業規則要分開

「只有客服能取消訂單」跟**誰**操作有關，是授權，失敗回 `403`。

「已出貨的訂單不能取消」跟誰操作無關，客服也不能取消，是商業規則，留在 service，通常回 `409`。這種不要放進 policy。

## 什麼時候不需要 policy

抽成 policy 是很乾淨的寫法，但只有一個入口、規則又簡單時，就是過度設計了。我傾向只有規則真的很複雜，帶來的價值超過維護成本，才採用。

切分本身也有代價。看一個 `cancel` 要跳 service、policy、`authorize` 三個檔案，很容易漏看其中一層的條件。

漏掉的部分不要靠人眼記得，靠測試補。特別是「不該通過」的情況：

```ts
it("一般客戶不能取消訂單", async () => {
  const operator = { id: "1", role: "customer" as const };

  await expect(orderService.cancel("order-1", operator)).rejects.toThrow(
    "FORBIDDEN"
  );
});
```

## 結論

切分是為了更好維護，但切到看不完整、上下文斷裂，就本末倒置了。
