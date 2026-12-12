# UDS7 Enterprise — Master Database ERD (Migrations 0001–0020)

```mermaid
erDiagram
  ORGANIZATIONS ||--o{ USERS : isolates
  ORGANIZATIONS ||--o{ ROLES : defines
  ORGANIZATIONS ||--o{ ITEMS : owns
  ORGANIZATIONS ||--o{ WAREHOUSES : operates
  ORGANIZATIONS ||--o{ SUPPLIERS : manages
  ORGANIZATIONS ||--o{ CUSTOMERS : serves

  USERS ||--o{ POS_SHIFTS : opens
  WAREHOUSES ||--o{ STORAGE_BINS : contains
  WAREHOUSES ||--o{ POS_TERMINALS : hosts

  ITEMS ||--o{ STOCK_BALANCES : tracks
  WAREHOUSES ||--o{ STOCK_BALANCES : stores
  ITEMS ||--o{ INVENTORY_TRANSACTIONS : logs

  SUPPLIERS ||--o{ PURCHASE_ORDERS : receives
  PURCHASE_ORDERS ||--o{ PURCHASE_ORDER_LINES : includes
  PURCHASE_ORDERS ||--o{ GOODS_RECEIPTS : fulfills
  GOODS_RECEIPTS ||--o{ INVENTORY_TRANSACTIONS : increments

  CUSTOMERS ||--o{ SALES_ORDERS : places
  SALES_ORDERS ||--o{ SALES_ORDER_LINES : contains
  SALES_ORDERS ||--o{ SHIPMENTS : dispatches
  SHIPMENTS ||--o{ INVENTORY_TRANSACTIONS : decrements

  POS_TERMINALS ||--o{ POS_SHIFTS : runs
  POS_SHIFTS ||--o{ POS_ORDERS : records
  POS_ORDERS ||--o{ POS_PAYMENTS : settles
  POS_ORDERS ||--o{ INVENTORY_TRANSACTIONS : deducts
```
