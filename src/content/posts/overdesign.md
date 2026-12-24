---
title: "過度設計"
pubDatetime: 2016-05-07T00:00:00+08:00
description: "在一個目前維護的專案中，看到一個相依性很高的 code，似乎是一個很棒的例子說明過度設計這件事。 撰寫者的美意 是讓 controller 內，只有一行就可以發"
draft: true
tags:
  - "bad smell"
---

在一個目前維護的專案中，看到一個相依性很高的 code，似乎是一個很棒的例子說明過度設計這件事。

**撰寫者的美意**

是讓 controller 內，只有一行就可以發出不同狀態的通知信，但這樣的設計卻帶來更多的災難。一個好的設計是什麼？基本原則不外乎是，一次變動只需影響到一個地方，每個最小單元只做一件事，並可充分表態自己的意圖。

**那這樣的設計問題在哪裡？**

- 當 Order 的 Type 有更名的時候，如果不是原設計者，接手人並不會知道同步去變更 CustomMailerService 內的 function 名稱，基本上他也不應該需要去做這件事。
- `CustomMailerService[status](order)` 隱含著，有可能會 `CustomMailerService.paymentConfirm` 只傳一個參數的意圖，另一個參數或許會是 null，《Clean Code》這本書上有提到，不應該傳入 null 為參數。
- 如果有一天 CustomMailerService 的 function 名稱需要修改，接手人也不容易察覺與 Order.type 有相關聯。

為了省下幾行 `if`，做出一套用字串呼叫 function 的彈性寫法，反而讓程式更難懂、更容易壞，這就是過度設計。

### 簡略架構

**OrderController**

```
let messageConfig = await CustomMailerService[status](order);
```

**Order**

```
type: DataTypes.ENUM('new', 'paymentConfirm', 'deliveryConfirm', 'orderCancel'),
```

**CustomMailerService**

```
orderConfirm: (result)
paymentConfirm: (order, email)
deliveryConfirm: (order)
```

對照上面兩段就會發現，`Order.type` 有 `new` 跟 `orderCancel`，但 `CustomMailerService` 沒有同名的 function（下單的叫 `orderConfirm`）。當 `status` 是這兩個值時，執行就會直接噴 `TypeError`，而且寫的當下很難察覺。
