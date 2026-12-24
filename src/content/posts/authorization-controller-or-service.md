---
title: "授權檢查該放 Controller 還是 Service？"
pubDatetime: 2026-12-24T20:00:00+08:00
description: "分清楚認證與授權，再依系統有幾個入口決定授權檢查的位置：只有 HTTP 時放 controller，還有 Socket 或排程時放 service。"
tags:
  - "軟體架構"
---

這個主題分成三篇：

1. [Controller 與 Service 的職責](/blog/posts/controller-vs-service/)
2. 授權檢查該放 Controller 還是 Service？（本篇）
3. [授權規則變多時，什麼時候該抽成 Policy？](/blog/posts/authorization-policy/)

我們常常會搞混「認證」和「授權」兩者，所以我們先分開來講。

## 什麼是認證？

**認證**是確認你是誰。例如 JWT Token 是否有效。失敗回 `401 Unauthorized`。

認證跟傳輸協定是綁在一起，所以一律在入口做，以 HTTP 為例就是在 controller 處理。

同樣是驗證一個 token，在不同的入口，就有可能有不一樣的做法：

|              | HTTP           | Socket                    |
| ------------ | -------------- | ------------------------- |
| token 放哪裡 | request header | 連線時的 `handshake.auth` |
| 什麼時候驗   | 每次請求       | 連線時一次                |
| 失敗怎麼回   | 回 `401`       | 拒絕連線                  |

```ts
// HTTP：每次請求都驗證 token
function authenticate(request, response, next) {
  try {
    const token = request.headers.authorization?.replace("Bearer ", "");
    request.user = verifyToken(token);
    next();
  } catch {
    response.status(401).end();
  }
}

// Socket：連線時驗證一次，之後沿用
io.use((socket, next) => {
  try {
    const user = verifyToken(socket.handshake.auth.token);
    socket.data.user = user;
    next();
  } catch {
    next(new Error("UNAUTHORIZED"));
  }
});
```

兩邊的 `verifyToken` 可以共用，不一樣的是上面這三件事。

## 授權放哪裡

**授權**是確認你能不能做這件事。例如能不能看這筆訂單、能不能取消訂單。失敗回 `403 Forbidden`。

以查訂單的詳細資訊為例，本人或客服都可以看，但要先查出訂單是誰的才能判斷，那該在 controller 檢查，還是交給 service 檢查？這就是讓人猶豫的地方。

```ts
// 查訂單詳情：本人或客服
const canViewOrder = user.role === "staff" || order.userId === user.id;
```

我的判斷方式是先看：**這個系統有幾個入口？**

## 情境一：只有一個 HTTP 入口

授權放在 controller（或 middleware）就夠了。

### 寫在 controller

service 只負責查資料，controller 自己判斷：

```ts
// orderService
async getById(orderId: string) {
  return this.orderDao.findById(orderId);
}

// HTTP controller：GET /api/orders/:orderId
async getOrder(request, response) {
  const order = await this.orderService.getById(request.params.orderId);
  if (!order) return response.status(404).json({ message: "Order not found" });

  const isOwner = order.userId === request.user.id;
  if (request.user.role !== "staff" && !isOwner) {
    return response.status(403).json({ message: "Forbidden" });
  }

  return response.status(200).json({ data: order });
}
```

這樣的優點是符合很多框架的慣例（middleware、guard），早早擋下，service 的方法不用多帶 currentUser，只要打開 controller 就看得到誰能呼叫。缺點是未來多增加一個入口，例如 Socket 等，就要記得再檢查一次。

## 情境二：有多個入口

除了 HTTP，還有 Socket、排程等入口時，授權放在 service，規則只寫一次。

### 如果還寫在 controller

多了 Socket 入口，controller 裡的判斷就要在 gateway 再寫一次：

```ts
// Socket gateway，socket.emit("getOrder", { orderId })
async onGetOrder(socket, { orderId }) {
  const order = await this.orderService.getById(orderId);
  if (!order) return socket.emit("error", "Order not found");

  // 同一條規則，又寫了一次
  const isOwner = order.userId === socket.data.user.id;
  if (socket.data.user.role !== "staff" && !isOwner) {
    return socket.emit("error", "Forbidden");
  }

  socket.emit("order", order);
}
```

以後規則改了，漏改一邊就是漏洞。

### 交給 service

規則寫在 service，兩個入口只傳入目前使用者，再轉換回應：

```ts
// orderService：規則只寫一次
async getOrder(orderId: string, currentUser: User) {
  const order = await this.orderDao.findById(orderId);
  if (!order) throw new Error("ORDER_NOT_FOUND");

  const isOwner = order.userId === currentUser.id;
  if (currentUser.role !== "staff" && !isOwner) throw new Error("FORBIDDEN");
  return order;
}

// 入口一：HTTP controller，GET /api/orders/:orderId
async getOrder(request, response) {
  try {
    const order = await this.orderService.getOrder(
      request.params.orderId,
      request.user
    );
    return response.status(200).json({ data: order });
  } catch (error) {
    if (error.message === "ORDER_NOT_FOUND") {
      return response.status(404).json({ message: "Order not found" });
    }
    if (error.message === "FORBIDDEN") {
      return response.status(403).json({ message: "Forbidden" });
    }
    return response.status(500).json({ message: "Internal server error" });
  }
}

// 入口二：Socket gateway
async onGetOrder(socket, { orderId }) {
  try {
    const order = await this.orderService.getOrder(orderId, socket.data.user);
    socket.emit("order", order);
  } catch (error) {
    socket.emit("error", error.message);
  }
}
```

優點是規則只有一個地方，不會因為少寫某個入口的檢查，而被繞過。缺點則是呼叫 `orderService.getOrder` 的時候，每次都要多帶 user 參數。早該被拒絕的請求，要走到 service 才擋下來。

## 補充：另一種常見的切法

上面是用「有幾個入口」決定放哪裡。另一種常見的切法，是看**檢查的時候要不要先查資料**。

**粗粒度：只看角色就能決定。** 例如「所有訂單列表只有客服能看」，不用查任何一筆訂單，請求一進來就能擋掉：

```ts
// GET /api/orders
if (request.user.role !== "staff") {
  return response.status(403).json({ message: "Forbidden" });
}
```

**細粒度：要看是哪一筆資料才能決定。** 例如「客戶只能看自己的訂單」，同樣是客戶，看 123 號可以、看 456 號不行。得先把訂單查出來，看它是誰的：

```ts
// GET /api/orders/:orderId
const order = await this.orderDao.findById(orderId);

const isOwner = order.userId === currentUser.id;
if (currentUser.role !== "staff" && !isOwner) throw new Error("FORBIDDEN");
```

這種切法會把粗粒度放在入口（controller 或 middleware），細粒度放在查得到資料的地方（service）。可以參考 [Spring Security 對 request 層與 method 層的比較](https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html)。

## 完整可執行範例

上面的範例是片段。下面這個檔案包含兩種情境的授權和測試，資料庫和外部套件用假的代替，可以直接執行。需要 Node.js 22.12 以上：

```bash
npm init -y
npm pkg set type=module
npm install -D vitest
npx vitest run
```

<details>
<summary>展開 authorization.test.ts</summary>

```ts
import { describe, expect, it, vi } from "vitest";

// ---- 假的 token 驗證與資料（實際專案換成 JWT 套件和資料庫） ----
type User = { id: string; role: "customer" | "staff" };
const tokens: Record<string, User> = {
  "may-token": { id: "1", role: "customer" },
  "staff-token": { id: "2", role: "staff" },
};
function verifyToken(token?: string) {
  const user = tokens[token ?? ""];
  if (!user) throw new Error("INVALID_TOKEN");
  return user;
}

// ---- 寫在 controller：兩個入口各自判斷 ----
type Order = { id: string; userId: string };
type FindById = (id: string) => Promise<Order | undefined>;

class OrderService {
  constructor(private readonly orderDao: { findById: FindById }) {}

  async getById(orderId: string) {
    return this.orderDao.findById(orderId);
  }
}

class OrderController {
  constructor(private readonly orderService: OrderService) {}

  async getOrder(request: any, response: any) {
    const order = await this.orderService.getById(request.params.orderId);
    if (!order) {
      return response.status(404).json({ message: "Order not found" });
    }

    const isOwner = order.userId === request.user.id;
    if (request.user.role !== "staff" && !isOwner) {
      return response.status(403).json({ message: "Forbidden" });
    }

    return response.status(200).json({ data: order });
  }
}

class OrderGateway {
  constructor(private readonly orderService: OrderService) {}

  async onGetOrder(socket: any, { orderId }: { orderId: string }) {
    const order = await this.orderService.getById(orderId);
    if (!order) return socket.emit("error", "Order not found");

    const isOwner = order.userId === socket.data.user.id;
    if (socket.data.user.role !== "staff" && !isOwner) {
      return socket.emit("error", "Forbidden");
    }

    socket.emit("order", order);
  }
}

// ---- 交給 service：規則只寫一次 ----
class OrderServiceWithAuth {
  constructor(private readonly orderDao: { findById: FindById }) {}

  async getOrder(orderId: string, currentUser: User) {
    const order = await this.orderDao.findById(orderId);
    if (!order) throw new Error("ORDER_NOT_FOUND");

    const isOwner = order.userId === currentUser.id;
    if (currentUser.role !== "staff" && !isOwner) throw new Error("FORBIDDEN");
    return order;
  }
}

class ThinOrderController {
  constructor(private readonly orderService: OrderServiceWithAuth) {}

  async getOrder(request: any, response: any) {
    try {
      const order = await this.orderService.getOrder(
        request.params.orderId,
        request.user
      );
      return response.status(200).json({ data: order });
    } catch (error: any) {
      if (error.message === "ORDER_NOT_FOUND") {
        return response.status(404).json({ message: "Order not found" });
      }
      if (error.message === "FORBIDDEN") {
        return response.status(403).json({ message: "Forbidden" });
      }
      return response.status(500).json({ message: "Internal server error" });
    }
  }
}

class ThinOrderGateway {
  constructor(private readonly orderService: OrderServiceWithAuth) {}

  async onGetOrder(socket: any, { orderId }: { orderId: string }) {
    try {
      const order = await this.orderService.getOrder(orderId, socket.data.user);
      socket.emit("order", order);
    } catch (error: any) {
      socket.emit("error", error.message);
    }
  }
}

// ---- 情境二：HTTP 和 Socket，認證各自做，授權放 service ----
function authenticate(request: any, response: any, next: () => void) {
  try {
    const token = request.headers.authorization?.replace("Bearer ", "");
    request.user = verifyToken(token);
    next();
  } catch {
    response.status(401).end();
  }
}

function authenticateSocket(socket: any, next: (error?: Error) => void) {
  try {
    const user = verifyToken(socket.handshake.auth.token);
    socket.data.user = user;
    next();
  } catch {
    next(new Error("UNAUTHORIZED"));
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

const orders: Order[] = [
  { id: "a", userId: "1" },
  { id: "b", userId: "9" },
];
const dao = { findById: async (id: string) => orders.find(o => o.id === id) };
const createSocket = (user: User) => ({ data: { user }, emit: vi.fn() });

describe.each([
  {
    name: "寫在 controller",
    controller: new OrderController(new OrderService(dao)),
    gateway: new OrderGateway(new OrderService(dao)),
    forbidden: "Forbidden",
  },
  {
    name: "交給 service",
    controller: new ThinOrderController(new OrderServiceWithAuth(dao)),
    gateway: new ThinOrderGateway(new OrderServiceWithAuth(dao)),
    forbidden: "FORBIDDEN",
  },
])("$name：本人或客服可以查訂單", ({ controller, gateway, forbidden }) => {
  it("HTTP 入口", async () => {
    const call = (user: User) => ({ user, params: { orderId: "b" } });

    const customer = createMockResponse();
    await controller.getOrder(call(tokens["may-token"]), customer);
    expect(customer.status).toHaveBeenCalledWith(403);

    const staff = createMockResponse();
    await controller.getOrder(call(tokens["staff-token"]), staff);
    expect(staff.status).toHaveBeenCalledWith(200);
  });

  it("Socket 入口", async () => {
    const customer = createSocket(tokens["may-token"]);
    await gateway.onGetOrder(customer, { orderId: "b" });
    expect(customer.emit).toHaveBeenCalledWith("error", forbidden);

    const owner = createSocket(tokens["may-token"]);
    await gateway.onGetOrder(owner, { orderId: "a" });
    expect(owner.emit).toHaveBeenCalledWith("order", orders[0]);
  });
});

describe("認證：兩個入口各自處理", () => {
  const orderService = new OrderServiceWithAuth(dao);

  it("HTTP：token 正確才會進到下一步", () => {
    const request: any = { headers: { authorization: "Bearer may-token" } };
    const next = vi.fn();
    authenticate(request, createMockResponse(), next);
    expect(next).toHaveBeenCalled();
    expect(request.user.id).toBe("1");

    const response = createMockResponse();
    authenticate({ headers: {} }, response, vi.fn());
    expect(response.status).toHaveBeenCalledWith(401);
  });

  it("Socket：認證通過後，授權一樣在 service 擋", async () => {
    const socket: any = {
      handshake: { auth: { token: "may-token" } },
      data: {},
    };
    authenticateSocket(socket, vi.fn());
    await expect(orderService.getOrder("b", socket.data.user)).rejects.toThrow(
      "FORBIDDEN"
    );
  });
});
```

</details>

## 結論

只有單一個入口（例如 HTTP），就放 controller，有多個入口就放 service。沒有絕對的對錯，只是設計架構上的取捨，畢竟每個方案都有優點跟缺點。

當同一條規則開始重複出現，下一個問題就是[規則該寫在哪](/blog/posts/authorization-policy/)。
