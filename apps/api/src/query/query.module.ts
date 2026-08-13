import { Module } from "@nestjs/common";
import { CacheService } from "./cache.service.ts";
import { MetadataController } from "./metadata.controller.ts";
import { ProjectsService } from "./projects.service.ts";
import { QueryController } from "./query.controller.ts";
import { QueryService } from "./query.service.ts";
import { StreamController } from "./stream.controller.ts";
import { StreamService } from "./stream.service.ts";

@Module({
  controllers: [MetadataController, QueryController, StreamController],
  providers: [QueryService, CacheService, ProjectsService, StreamService],
  exports: [QueryService, CacheService],
})
export class QueryModule {}
