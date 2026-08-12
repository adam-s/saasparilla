import { Module } from "@nestjs/common";
import { MetadataController } from "./metadata.controller.ts";
import { QueryController } from "./query.controller.ts";
import { QueryService } from "./query.service.ts";

@Module({
  controllers: [MetadataController, QueryController],
  providers: [QueryService],
  exports: [QueryService],
})
export class QueryModule {}
