import { definePrismaConfig } from "@prisma/cli-engine";
import { defineConfig as definePostgresOrm } from "@prisma/orm-postgres/config";

export default definePrismaConfig({
  orm: definePostgresOrm({
    contract: "prisma/schema.prisma",
    migrations: {
      dir: "migrations",
    },
  }),
});
