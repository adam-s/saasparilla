import { Module } from "@nestjs/common";
import { CacheService } from "./cache.service.ts";
import { MetadataController } from "./metadata.controller.ts";
import { ProjectsService } from "./projects.service.ts";
import { QueryController } from "./query.controller.ts";
import { QueryService } from "./query.service.ts";

@Module({
  controllers: [MetadataController, QueryController],
  providers: [QueryService, CacheService, ProjectsService],
  exports: [QueryService, CacheService],
})
export class QueryModule {}
