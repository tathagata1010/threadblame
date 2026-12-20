import java.util.concurrent.*;
import java.util.concurrent.locks.*;
public class Stuck {
  static final Object orders = new Object(), stock = new Object();
  static final ReentrantLock ledger = new ReentrantLock();
  static void nap(long ms){ try { Thread.sleep(ms); } catch (InterruptedException e) {} }
  static void placeOrder(){ synchronized(orders){ nap(300); synchronized(stock){ nap(1); } } }
  static void restock(){ synchronized(stock){ nap(300); synchronized(orders){ nap(1); } } }
  static void exportLedger(){ ledger.lock(); try { nap(600000); } finally { ledger.unlock(); } }
  static void postPayment(){ ledger.lock(); ledger.unlock(); }
  static void recalculate(){ long x=0; while(true) x+=System.nanoTime(); }
  public static void main(String[] a){
    new Thread(Stuck::placeOrder,"order-worker").start();
    new Thread(Stuck::restock,"stock-worker").start();
    new Thread(Stuck::exportLedger,"ledger-export").start();
    nap(200);
    ExecutorService p=Executors.newFixedThreadPool(5, new ThreadFactory(){int n=0; public Thread newThread(Runnable r){return new Thread(r,"payment-"+(++n));}});
    for(int i=0;i<5;i++) p.submit(Stuck::postPayment);
    ExecutorService idle=Executors.newFixedThreadPool(4); for(int i=0;i<4;i++) idle.submit(()->{});
    new Thread(Stuck::recalculate,"price-refresh").start();
  }
}
