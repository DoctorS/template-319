import { Module } from '@nestjs/common';
import { AccountResolver } from './account.resolver.js';
import { WalletResolver } from './wallet.resolver.js';
import { WalletService } from './wallet.service.js';
import { WalletLoader } from './wallet.loader.js';

@Module({
  providers: [WalletResolver, AccountResolver, WalletService, WalletLoader],
})
export class WalletModule {}
