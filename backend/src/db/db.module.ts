import { Global, Module, OnApplicationShutdown } from '@nestjs/common';
import { Db, dataDir } from './db';

/** The database, opened once before anything that reads from it is created. */
@Global()
@Module({
  providers: [{ provide: Db, useFactory: () => Db.open(dataDir()) }],
  exports: [Db],
})
export class DbModule implements OnApplicationShutdown {
  constructor(private readonly db: Db) {}

  onApplicationShutdown() {
    return this.db.close();
  }
}
